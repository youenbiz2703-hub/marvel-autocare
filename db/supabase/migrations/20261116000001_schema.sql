-- Marvel Autocare, Phase 1: core schema
-- Money is stored in sen (RM 1.00 = 100). Times are timestamptz; reports use Asia/Kuala_Lumpur.

create extension if not exists pgcrypto with schema extensions;

-- ---------- Types ----------
create type public.staff_role      as enum ('owner', 'manager', 'counter');
create type public.body_type       as enum ('sedan', 'suv', 'mpv', 'hatchback', 'other');
create type public.car_rule        as enum ('any_registered_car', 'one_named_car');
create type public.payment_method  as enum ('cash', 'card', 'duitnow', 'ewallet', 'other');
create type public.sale_status     as enum ('pending_approval', 'completed', 'voided');
create type public.approval_kind   as enum ('discount', 'car_change', 'add_car');
create type public.approval_status as enum ('pending', 'approved', 'declined', 'cancelled');
create type public.item_type       as enum ('package', 'service');

-- ---------- Helpers ----------
-- "abc 1234" -> "ABC1234"
create or replace function public.normalize_plate(p text) returns text
language sql immutable as $$
  select upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g'))
$$;

-- "+60 12-345 6789" -> "0123456789"
create or replace function public.normalize_phone(p text) returns text
language sql immutable as $$
  select regexp_replace(
           regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g'),
           '^60', '0')
$$;

-- ---------- Branches and staff ----------
create table public.branches (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,                -- e.g. 'HQ'
  name        text not null,
  is_hq       boolean not null default false,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table public.staff (
  id                 uuid primary key references auth.users (id) on delete cascade,
  full_name          text not null,
  role               public.staff_role not null,
  branch_id          uuid references public.branches (id),   -- null = all branches (owner)
  approval_pin_hash  text,                                     -- bcrypt; managers and owner only
  max_discount_sen   integer check (max_discount_sen is null or max_discount_sen >= 0),
  active             boolean not null default true,
  created_at         timestamptz not null default now(),
  constraint staff_branch_required check (role = 'owner' or branch_id is not null)
);

-- ---------- Customers and cars ----------
create table public.customers (
  id              uuid primary key default gen_random_uuid(),
  full_name       text not null check (length(trim(full_name)) > 0),
  phone           text not null unique check (phone ~ '^0[0-9]{8,10}$'),
  page_token      text not null unique
                  default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  consent_at      timestamptz not null,               -- privacy notice accepted
  home_branch_id  uuid references public.branches (id),
  created_by      uuid references public.staff (id),
  created_at      timestamptz not null default now(),
  legacy_ref      text                                -- id in the old SIS data, for the import
);

create table public.vehicles (
  id           uuid primary key default gen_random_uuid(),
  customer_id  uuid not null references public.customers (id) on delete cascade,
  plate        text not null unique check (plate ~ '^[A-Z0-9]{2,12}$'),
  brand_model  text,
  body_type    public.body_type not null default 'other',
  active       boolean not null default true,         -- false while waiting for approval
  created_at   timestamptz not null default now()
);
create index vehicles_customer_idx on public.vehicles (customer_id);

-- ---------- Price list ----------
create table public.package_types (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  uses_total     integer not null check (uses_total > 0),
  price_sen      integer not null check (price_sen >= 0),
  validity_days  integer check (validity_days is null or validity_days > 0),
  car_rule       public.car_rule not null default 'any_registered_car',
  active         boolean not null default true,
  created_at     timestamptz not null default now()
);

create table public.services (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  price_sen   integer not null check (price_sen >= 0),
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

-- ---------- Sales ----------
create table public.sales (
  id              uuid primary key default gen_random_uuid(),
  branch_id       uuid not null references public.branches (id),
  customer_id     uuid references public.customers (id),     -- null = walk-in
  vehicle_id      uuid references public.vehicles (id),
  staff_id        uuid not null references public.staff (id),
  status          public.sale_status not null,
  subtotal_sen    integer not null check (subtotal_sen >= 0),
  discount_sen    integer not null default 0 check (discount_sen >= 0),
  total_sen       integer generated always as (subtotal_sen - discount_sen) stored,
  payment_method  public.payment_method not null,
  created_at      timestamptz not null default now(),
  completed_at    timestamptz,
  constraint discount_not_above_subtotal check (discount_sen <= subtotal_sen)
);
create index sales_branch_time_idx on public.sales (branch_id, created_at);
create index sales_customer_idx on public.sales (customer_id);

create table public.sale_items (
  id               uuid primary key default gen_random_uuid(),
  sale_id          uuid not null references public.sales (id) on delete cascade,
  item_type        public.item_type not null,
  package_type_id  uuid references public.package_types (id),
  service_id       uuid references public.services (id),
  description      text not null,
  list_price_sen   integer not null check (list_price_sen >= 0),
  quantity         integer not null default 1 check (quantity between 1 and 20),
  constraint item_has_one_source check (
    (item_type = 'package' and package_type_id is not null and service_id is null) or
    (item_type = 'service' and service_id is not null and package_type_id is null))
);
create index sale_items_sale_idx on public.sale_items (sale_id);

-- ---------- Customer packages and usage ----------
create table public.customer_packages (
  id               uuid primary key default gen_random_uuid(),
  customer_id      uuid not null references public.customers (id),
  package_type_id  uuid references public.package_types (id),   -- null for imported legacy packages
  name             text not null,                              -- copied at sale time
  car_rule         public.car_rule not null,
  vehicle_id       uuid references public.vehicles (id),        -- required when car_rule = one_named_car
  uses_total       integer not null check (uses_total > 0),
  uses_remaining   integer not null check (uses_remaining >= 0),
  expires_at       timestamptz,
  sale_id          uuid references public.sales (id),
  branch_id        uuid references public.branches (id),        -- where it was sold
  legacy_ref       text,
  created_at       timestamptz not null default now(),
  constraint remaining_not_above_total check (uses_remaining <= uses_total),
  constraint named_car_needs_vehicle check (car_rule = 'any_registered_car' or vehicle_id is not null)
);
create index customer_packages_customer_idx on public.customer_packages (customer_id);

create table public.package_usages (
  id                   uuid primary key default gen_random_uuid(),
  customer_package_id  uuid not null references public.customer_packages (id),
  vehicle_id           uuid not null references public.vehicles (id),
  branch_id            uuid not null references public.branches (id),
  staff_id             uuid not null references public.staff (id),
  balance_after        integer not null check (balance_after >= 0),
  used_at              timestamptz not null default now()
);
create index package_usages_pkg_idx on public.package_usages (customer_package_id);
create index package_usages_time_idx on public.package_usages (branch_id, used_at);

-- ---------- Approvals ----------
create table public.approval_requests (
  id                   uuid primary key default gen_random_uuid(),
  kind                 public.approval_kind not null,
  status               public.approval_status not null default 'pending',
  branch_id            uuid not null references public.branches (id),
  sale_id              uuid references public.sales (id),
  customer_package_id  uuid references public.customer_packages (id),
  vehicle_id           uuid references public.vehicles (id),
  amount_sen           integer check (amount_sen is null or amount_sen > 0),
  reason               text not null check (length(trim(reason)) >= 3),
  requested_by         uuid not null references public.staff (id),
  requested_at         timestamptz not null default now(),
  decided_by           uuid references public.staff (id),
  decided_at           timestamptz,
  decision_note        text
);
create index approval_requests_open_idx on public.approval_requests (branch_id) where status = 'pending';

-- ---------- Customer-facing ----------
create table public.promotions (
  id          uuid primary key default gen_random_uuid(),
  title       text not null,
  details     text,
  starts_on   date not null,
  ends_on     date not null,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  constraint promo_dates check (ends_on >= starts_on)
);

create table public.reviews (
  id           uuid primary key default gen_random_uuid(),
  customer_id  uuid not null references public.customers (id),
  rating       integer not null check (rating between 1 and 5),
  comment      text check (comment is null or length(comment) <= 1000),
  created_at   timestamptz not null default now()
);

-- ---------- Audit ----------
create table public.audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor      uuid,
  action     text not null,
  entity     text not null,
  entity_id  uuid,
  details    jsonb not null default '{}'::jsonb
);
create index audit_log_at_idx on public.audit_log (at);
