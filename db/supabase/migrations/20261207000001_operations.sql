-- Day-to-day car wash operations:
--   1. Prices by car size (a wash for an MPV can cost more than for a sedan)
--   2. The wash queue: each car from check-in to collection, with timings
--   3. End-of-day cash closing: counted cash against what the system expected

-- ---------- 1. Prices by car size ----------
-- Optional. A package or service without a row here sells at its normal price.
create table public.size_prices (
  id               uuid primary key default gen_random_uuid(),
  package_type_id  uuid references public.package_types (id) on delete cascade,
  service_id       uuid references public.services (id) on delete cascade,
  body_type        public.body_type not null,
  price_sen        integer not null check (price_sen >= 0),
  check ((package_type_id is null) <> (service_id is null)),
  unique (package_type_id, body_type),
  unique (service_id, body_type)
);
alter table public.size_prices enable row level security;
grant select on public.size_prices to authenticated;
grant insert, update, delete on public.size_prices to authenticated;
create policy staff_read_size_prices on public.size_prices for select to authenticated using (public.is_staff());
create policy owner_write_size_prices on public.size_prices for all to authenticated
  using (public.my_role() = 'owner') with check (public.my_role() = 'owner');

create or replace function public.price_for(p_type text, p_id uuid, p_vehicle_id uuid)
returns integer language sql stable security definer set search_path = public as $$
  select coalesce(
    (select sp.price_sen from public.size_prices sp join public.vehicles v on v.id = p_vehicle_id
      where sp.body_type = v.body_type
        and ((p_type = 'package' and sp.package_type_id = p_id) or (p_type = 'service' and sp.service_id = p_id))),
    case p_type when 'package' then (select price_sen from public.package_types where id = p_id)
                else (select price_sen from public.services where id = p_id) end)
$$;

-- create_sale now charges the size price for the chosen car. Prices still come
-- only from the database; the counter cannot type a price.
create or replace function public.create_sale(
  p_branch_id uuid, p_customer_id uuid, p_vehicle_id uuid, p_items jsonb,
  p_payment_method public.payment_method, p_discount_sen integer default 0, p_reason text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  s public.staff := public.require_staff();
  v_sale uuid; v_subtotal integer := 0; v_item jsonb; v_qty integer; v_price integer; v_name text;
  v_rule public.car_rule; v_has_package boolean := false; v_discount integer := coalesce(p_discount_sen, 0);
  v_self_approve boolean; v_body public.body_type;
begin
  perform public.check_branch(s, p_branch_id);
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Nothing to sell';
  end if;
  if p_vehicle_id is not null and not exists (
       select 1 from public.vehicles where id = p_vehicle_id and customer_id is not distinct from p_customer_id and active) then
    raise exception 'This car is not an active car of this customer';
  end if;
  if v_discount < 0 then raise exception 'Discount cannot be negative'; end if;
  select body_type into v_body from public.vehicles where id = p_vehicle_id;

  insert into public.sales (branch_id, customer_id, vehicle_id, staff_id, status, subtotal_sen, discount_sen, payment_method)
  values (p_branch_id, p_customer_id, p_vehicle_id, s.id, 'pending_approval', 0, 0, p_payment_method)
  returning id into v_sale;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_qty := coalesce((v_item->>'qty')::integer, 1);
    if v_qty < 1 or v_qty > 50 then raise exception 'Quantity must be between 1 and 50'; end if;
    if v_item->>'type' = 'package' then
      select name, car_rule into v_name, v_rule
      from public.package_types where id = (v_item->>'id')::uuid and active;
      if not found then raise exception 'Package is not on sale'; end if;
      if p_customer_id is null then raise exception 'Packages can only be sold to a registered customer'; end if;
      if v_rule = 'one_named_car' and p_vehicle_id is null then
        raise exception '% is for one named car: choose the car first', v_name;
      end if;
      v_has_package := true;
      v_price := public.price_for('package', (v_item->>'id')::uuid, p_vehicle_id);
      insert into public.sale_items (sale_id, item_type, package_type_id, description, list_price_sen, quantity)
      values (v_sale, 'package', (v_item->>'id')::uuid, v_name, v_price, v_qty);
    elsif v_item->>'type' = 'service' then
      select name into v_name from public.services where id = (v_item->>'id')::uuid and active;
      if not found then raise exception 'Service is not on the price list'; end if;
      v_price := public.price_for('service', (v_item->>'id')::uuid, p_vehicle_id);
      insert into public.sale_items (sale_id, item_type, service_id, description, list_price_sen, quantity)
      values (v_sale, 'service', (v_item->>'id')::uuid, v_name, v_price, v_qty);
    else
      raise exception 'Unknown item type %', v_item->>'type';
    end if;
    v_subtotal := v_subtotal + v_price * v_qty;
  end loop;

  if v_discount > v_subtotal then raise exception 'Discount is more than the sale total'; end if;
  update public.sales set subtotal_sen = v_subtotal, discount_sen = v_discount where id = v_sale;

  if v_discount = 0 then
    perform public.complete_sale_internal(v_sale);
  else
    if p_reason is null or length(trim(p_reason)) < 3 then
      raise exception 'A reason is required for any discount';
    end if;
    v_self_approve := s.role = 'owner' or (s.role = 'manager' and v_discount <= coalesce(s.max_discount_sen, 0));
    insert into public.approval_requests (kind, status, branch_id, sale_id, amount_sen, reason, requested_by, decided_by, decided_at)
    values ('discount',
            case when v_self_approve then 'approved'::public.approval_status else 'pending' end,
            p_branch_id, v_sale, v_discount, trim(p_reason), s.id,
            case when v_self_approve then s.id end,
            case when v_self_approve then now() end);
    if v_self_approve then perform public.complete_sale_internal(v_sale); end if;
  end if;

  perform public.log_audit(s.id, 'create_sale', 'sale', v_sale,
    jsonb_build_object('subtotal_sen', v_subtotal, 'discount_sen', v_discount, 'has_package', v_has_package, 'body_type', v_body));
  return v_sale;
end $$;

-- ---------- 2. Wash queue ----------
create type public.job_status as enum ('waiting', 'washing', 'ready', 'collected', 'cancelled');

create table public.wash_jobs (
  id            uuid primary key default gen_random_uuid(),
  branch_id     uuid not null references public.branches (id),
  customer_id   uuid references public.customers (id),
  vehicle_id    uuid references public.vehicles (id),
  plate         text not null check (plate ~ '^[A-Z0-9]{2,12}$'),
  services      text not null check (length(trim(services)) between 2 and 200),
  sale_id       uuid references public.sales (id),
  bay           text check (bay is null or length(bay) <= 20),
  washer        text check (washer is null or length(washer) <= 60),
  notes         text check (notes is null or length(notes) <= 500),
  status        public.job_status not null default 'waiting',
  created_by    uuid references public.staff (id),
  created_at    timestamptz not null default now(),
  started_at    timestamptz,
  ready_at      timestamptz,
  collected_at  timestamptz
);
create index wash_jobs_branch_day on public.wash_jobs (branch_id, created_at);
create unique index wash_jobs_one_open_per_plate on public.wash_jobs (branch_id, plate)
  where status in ('waiting', 'washing', 'ready');

alter table public.wash_jobs enable row level security;
grant select on public.wash_jobs to authenticated;
create policy staff_read_jobs on public.wash_jobs for select to authenticated
  using (public.is_staff() and (public.my_role() = 'owner' or branch_id = public.my_branch()));

-- Check a car in. A registered plate links to its customer automatically.
create or replace function public.check_in_car(
  p_branch_id uuid, p_plate text, p_services text, p_bay text default null, p_notes text default null, p_sale_id uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); v_plate text := public.normalize_plate(p_plate); v_veh public.vehicles; v_id uuid;
begin
  perform public.check_branch(s, p_branch_id);
  if v_plate is null or v_plate !~ '^[A-Z0-9]{2,12}$' then raise exception 'Enter a valid car plate'; end if;
  if exists (select 1 from public.wash_jobs where branch_id = p_branch_id and plate = v_plate and status in ('waiting', 'washing', 'ready')) then
    raise exception 'Car % is already in the queue', v_plate;
  end if;
  select * into v_veh from public.vehicles where plate = v_plate;
  insert into public.wash_jobs (branch_id, customer_id, vehicle_id, plate, services, sale_id, bay, notes, created_by)
  values (p_branch_id, v_veh.customer_id, v_veh.id, v_plate, trim(p_services), p_sale_id,
          nullif(trim(coalesce(p_bay, '')), ''), nullif(trim(coalesce(p_notes, '')), ''), s.id)
  returning id into v_id;
  perform public.log_audit(s.id, 'check_in_car', 'wash_job', v_id, jsonb_build_object('plate', v_plate));
  return v_id;
end $$;

-- Move a car along: waiting -> washing -> ready -> collected (or cancelled).
create or replace function public.set_job_status(
  p_job_id uuid, p_status public.job_status, p_bay text default null, p_washer text default null)
returns void language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); j public.wash_jobs; ok boolean;
begin
  select * into j from public.wash_jobs where id = p_job_id for update;
  if not found then raise exception 'Car not found in the queue'; end if;
  perform public.check_branch(s, j.branch_id);
  ok := case j.status::text
    when 'waiting' then p_status::text in ('washing', 'cancelled')
    when 'washing' then p_status::text in ('ready', 'waiting', 'cancelled')
    when 'ready'   then p_status::text in ('collected', 'washing')
    else false end;
  if not ok then raise exception 'A car that is % cannot be moved to %', j.status, p_status; end if;
  update public.wash_jobs set
    status = p_status,
    bay = coalesce(nullif(trim(coalesce(p_bay, '')), ''), bay),
    washer = coalesce(nullif(trim(coalesce(p_washer, '')), ''), washer),
    started_at = case when p_status = 'washing' and started_at is null then now() else started_at end,
    ready_at = case when p_status = 'ready' then now() else ready_at end,
    collected_at = case when p_status = 'collected' then now() else collected_at end
  where id = j.id;
  perform public.log_audit(s.id, 'job_' || p_status::text, 'wash_job', j.id);
end $$;

-- Today's queue numbers for the screen header.
create or replace function public.queue_stats(p_branch_id uuid, p_day date default null)
returns jsonb language sql stable security definer set search_path = public as $$
  with d as (select coalesce(p_day, (now() at time zone 'Asia/Kuala_Lumpur')::date) as day),
  jobs as (
    select j.* from public.wash_jobs j, d
    where public.is_staff() and (public.my_role() = 'owner' or j.branch_id = public.my_branch())
      and j.branch_id = p_branch_id and (j.created_at at time zone 'Asia/Kuala_Lumpur')::date = d.day)
  select jsonb_build_object(
    'checked_in', count(*) filter (where status <> 'cancelled'),
    'waiting', count(*) filter (where status = 'waiting'),
    'washing', count(*) filter (where status = 'washing'),
    'ready', count(*) filter (where status = 'ready'),
    'collected', count(*) filter (where status = 'collected'),
    'avg_wash_minutes', round(avg(extract(epoch from ready_at - started_at) / 60) filter (where ready_at is not null and started_at is not null)),
    'avg_wait_minutes', round(avg(extract(epoch from started_at - created_at) / 60) filter (where started_at is not null)))
  from jobs
$$;

-- ---------- 3. End-of-day cash closing ----------
create table public.day_closings (
  id                uuid primary key default gen_random_uuid(),
  branch_id         uuid not null references public.branches (id),
  business_day      date not null,
  expected_cash_sen integer not null,
  counted_cash_sen  integer not null check (counted_cash_sen >= 0),
  variance_sen      integer generated always as (counted_cash_sen - expected_cash_sen) stored,
  note              text,
  closed_by         uuid not null references public.staff (id),
  closed_at         timestamptz not null default now(),
  unique (branch_id, business_day)
);
alter table public.day_closings enable row level security;
grant select on public.day_closings to authenticated;
create policy managers_read_closings on public.day_closings for select to authenticated
  using (public.my_role() = 'owner' or (public.my_role() = 'manager' and branch_id = public.my_branch()));

create or replace function public.expected_cash(p_branch_id uuid, p_day date) returns integer
language sql stable security definer set search_path = public as $$
  select coalesce(sum(total_sen), 0)::integer from public.sales
  where public.my_role() in ('owner', 'manager') and branch_id = p_branch_id and status = 'completed' and payment_method = 'cash'
    and (completed_at at time zone 'Asia/Kuala_Lumpur')::date = p_day
$$;

-- Manager or owner counts the drawer. Any difference needs a note.
create or replace function public.close_day(p_branch_id uuid, p_day date, p_counted_cash_sen integer, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); v_expected integer; v_row public.day_closings;
begin
  if s.role not in ('owner', 'manager') then raise exception 'Only a manager or the owner can close the day' using errcode = '42501'; end if;
  perform public.check_branch(s, p_branch_id);
  if p_day > (now() at time zone 'Asia/Kuala_Lumpur')::date then raise exception 'That day has not happened yet'; end if;
  if p_counted_cash_sen is null or p_counted_cash_sen < 0 then raise exception 'Enter the cash counted'; end if;
  v_expected := public.expected_cash(p_branch_id, p_day);
  if p_counted_cash_sen <> v_expected and length(trim(coalesce(p_note, ''))) < 3 then
    raise exception 'The cash is RM % different from the system. Add a note explaining why.', round(abs(p_counted_cash_sen - v_expected) / 100.0, 2);
  end if;
  insert into public.day_closings (branch_id, business_day, expected_cash_sen, counted_cash_sen, note, closed_by)
  values (p_branch_id, p_day, v_expected, p_counted_cash_sen, nullif(trim(coalesce(p_note, '')), ''), s.id)
  returning * into v_row;
  perform public.log_audit(s.id, 'close_day', 'branch', p_branch_id,
    jsonb_build_object('day', p_day, 'expected_sen', v_expected, 'counted_sen', p_counted_cash_sen));
  return to_jsonb(v_row);
exception when unique_violation then
  raise exception 'This day is already closed for this branch';
end $$;

-- ---------- Access ----------
revoke all on function
  public.price_for(text, uuid, uuid), public.check_in_car(uuid, text, text, text, text, uuid),
  public.set_job_status(uuid, public.job_status, text, text), public.queue_stats(uuid, date),
  public.expected_cash(uuid, date), public.close_day(uuid, date, integer, text)
from public, anon, authenticated;
grant execute on function
  public.price_for(text, uuid, uuid), public.check_in_car(uuid, text, text, text, text, uuid),
  public.set_job_status(uuid, public.job_status, text, text), public.queue_stats(uuid, date),
  public.expected_cash(uuid, date), public.close_day(uuid, date, integer, text)
to authenticated;
