-- Marvel Autocare: online payment (gateway-ready) and staff account management.
--
-- Online payment flow
--   1. Counter creates a sale with payment method 'online'. Once any discount is
--      approved, the sale waits in 'awaiting_payment' (no package issued yet).
--   2. The payment-create server function calls start_online_payment() as the
--      staff member, asks the gateway for a checkout link, and stores it with
--      attach_checkout() (server only).
--   3. The gateway calls the payment-webhook server function, which checks the
--      signature and calls record_payment_event() (server only). A paid event
--      for the right amount completes the sale and issues the package.
--   Webhooks can arrive twice or out of order: each event is recorded once, and
--   a sale is only ever completed once.

alter type public.payment_method add value if not exists 'online';
alter type public.sale_status add value if not exists 'awaiting_payment';

create type public.payment_status as enum ('pending', 'paid', 'failed', 'expired', 'cancelled');

create table public.payments (
  id            uuid primary key default gen_random_uuid(),
  sale_id       uuid not null references public.sales (id),
  provider      text not null check (provider in ('hitpay', 'test')),
  provider_ref  text,
  amount_sen    integer not null check (amount_sen > 0),
  currency      text not null default 'MYR',
  status        public.payment_status not null default 'pending',
  checkout_url  text,
  created_by    uuid references public.staff (id),
  created_at    timestamptz not null default now(),
  paid_at       timestamptz,
  last_event    jsonb
);
create unique index payments_provider_ref on public.payments (provider, provider_ref) where provider_ref is not null;
-- one open link per sale; two paid rows can exist if a customer really paid twice (flagged for refund)
create unique index payments_one_open_per_sale on public.payments (sale_id) where status = 'pending';

create table public.payment_events (
  id           bigint generated always as identity primary key,
  provider     text not null,
  event_key    text not null,
  payment_id   uuid references public.payments (id),
  outcome      text,
  received_at  timestamptz not null default now(),
  body         jsonb not null,
  unique (provider, event_key)
);

alter table public.payments enable row level security;
alter table public.payment_events enable row level security;
grant select on public.payments to authenticated;
grant select on public.payment_events to authenticated;
create policy staff_read_payments on public.payments for select to authenticated using (public.is_staff());
create policy owner_read_payment_events on public.payment_events for select to authenticated using (public.my_role() = 'owner');

-- A sale paid online only completes (and issues its packages) once paid.
create or replace function public.complete_sale_internal(p_sale_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare sale public.sales; it record; i integer;
begin
  select * into sale from public.sales where id = p_sale_id for update;
  if not found or sale.status::text not in ('pending_approval', 'awaiting_payment') then
    raise exception 'This sale is not open';
  end if;
  if sale.payment_method::text = 'online'
     and not exists (select 1 from public.payments where sale_id = sale.id and status = 'paid') then
    update public.sales set status = 'awaiting_payment' where id = p_sale_id;
    return;
  end if;
  update public.sales set status = 'completed', completed_at = now() where id = p_sale_id;
  for it in
    select si.quantity, pt.id as package_type_id, pt.name, pt.uses_total, pt.validity_days, pt.car_rule
    from public.sale_items si join public.package_types pt on pt.id = si.package_type_id
    where si.sale_id = p_sale_id and si.item_type = 'package'
  loop
    for i in 1..it.quantity loop
      insert into public.customer_packages
        (customer_id, package_type_id, name, car_rule, vehicle_id, uses_total, uses_remaining, expires_at, sale_id, branch_id)
      values
        (sale.customer_id, it.package_type_id, it.name, it.car_rule,
         case when it.car_rule = 'one_named_car' then sale.vehicle_id end,
         it.uses_total, it.uses_total,
         case when it.validity_days is not null then now() + make_interval(days => it.validity_days) end,
         sale.id, sale.branch_id);
    end loop;
  end loop;
end $$;

-- Staff: open a payment for a sale waiting for online payment. A new call
-- replaces an unpaid earlier link (for example if the customer closed it).
create or replace function public.start_online_payment(p_sale_id uuid, p_provider text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); sale public.sales; v_id uuid; v_name text; v_phone text;
begin
  select * into sale from public.sales where id = p_sale_id for update;
  if not found then raise exception 'Sale not found'; end if;
  perform public.check_branch(s, sale.branch_id);
  if sale.status::text <> 'awaiting_payment' then raise exception 'This sale is not waiting for an online payment'; end if;
  if p_provider not in ('hitpay', 'test') then raise exception 'Unknown payment provider'; end if;
  if exists (select 1 from public.payments where sale_id = sale.id and status = 'paid') then
    raise exception 'This sale is already paid';
  end if;
  update public.payments set status = 'cancelled' where sale_id = sale.id and status = 'pending';
  insert into public.payments (sale_id, provider, amount_sen, created_by)
  values (sale.id, p_provider, sale.total_sen, s.id) returning id into v_id;
  select full_name, phone into v_name, v_phone from public.customers where id = sale.customer_id;
  perform public.log_audit(s.id, 'start_online_payment', 'sale', sale.id, jsonb_build_object('payment_id', v_id, 'amount_sen', sale.total_sen));
  return jsonb_build_object('payment_id', v_id, 'amount_sen', sale.total_sen, 'currency', 'MYR',
    'reference', 'MA-' || upper(left(replace(v_id::text, '-', ''), 12)),
    'purpose', 'Marvel Autocare',
    'customer_name', v_name, 'customer_phone', v_phone);
end $$;

-- Server only: store the gateway's reference and checkout link.
create or replace function public.attach_checkout(p_payment_id uuid, p_provider_ref text, p_url text)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.payments set provider_ref = p_provider_ref, checkout_url = p_url
  where id = p_payment_id and status = 'pending';
  if not found then raise exception 'Payment is not open'; end if;
end $$;

-- Server only: a verified gateway event. Returns what happened.
create or replace function public.record_payment_event(
  p_provider text, p_event_key text, p_provider_ref text, p_status text,
  p_amount_sen integer, p_currency text, p_body jsonb)
returns text language plpgsql security definer set search_path = public as $$
declare pay public.payments; sale public.sales; v_event bigint; v_outcome text;
begin
  insert into public.payment_events (provider, event_key, body)
  values (p_provider, p_event_key, coalesce(p_body, '{}'::jsonb))
  on conflict (provider, event_key) do nothing
  returning id into v_event;
  if v_event is null then return 'duplicate'; end if;

  select * into pay from public.payments where provider = p_provider and provider_ref = p_provider_ref for update;
  if not found then
    update public.payment_events set outcome = 'unknown_payment' where id = v_event;
    return 'unknown_payment';
  end if;
  update public.payments set last_event = p_body where id = pay.id;

  if p_status = 'paid' then
    if pay.status = 'paid' then
      v_outcome := 'already_paid';
    elsif p_amount_sen is distinct from pay.amount_sen or upper(coalesce(p_currency, '')) <> pay.currency then
      v_outcome := 'amount_mismatch';
      perform public.log_audit(null, 'payment_amount_mismatch', 'payment', pay.id,
        jsonb_build_object('expected_sen', pay.amount_sen, 'got_sen', p_amount_sen, 'currency', p_currency));
    elsif pay.status = 'cancelled' then
      -- paid on a link that was replaced, or after the customer paid at the counter
      update public.payments set status = 'paid', paid_at = now() where id = pay.id;
      select * into sale from public.sales where id = pay.sale_id for update;
      if sale.status::text = 'awaiting_payment'
         and not exists (select 1 from public.payments where sale_id = sale.id and status = 'paid' and id <> pay.id) then
        update public.payments set status = 'cancelled' where sale_id = sale.id and status = 'pending';
        perform public.complete_sale_internal(sale.id);
        v_outcome := 'completed';
      else
        v_outcome := 'needs_refund';
        perform public.log_audit(null, 'payment_needs_refund', 'payment', pay.id, jsonb_build_object('sale_id', pay.sale_id));
      end if;
    else
      update public.payments set status = 'paid', paid_at = now() where id = pay.id;
      select * into sale from public.sales where id = pay.sale_id for update;
      if sale.status::text = 'awaiting_payment' then
        perform public.complete_sale_internal(sale.id);
        v_outcome := 'completed';
      else
        v_outcome := 'paid';
      end if;
    end if;
  elsif p_status in ('failed', 'expired') then
    if pay.status = 'pending' then
      update public.payments set status = p_status::public.payment_status where id = pay.id;
    end if;
    v_outcome := p_status;
  else
    v_outcome := 'ignored';
  end if;

  update public.payment_events set payment_id = pay.id, outcome = v_outcome where id = v_event;
  perform public.log_audit(null, 'payment_event', 'payment', pay.id, jsonb_build_object('status', p_status, 'outcome', v_outcome));
  return v_outcome;
end $$;

-- Staff: the customer paid by cash, card or DuitNow at the counter instead.
create or replace function public.pay_at_counter_instead(p_sale_id uuid, p_method public.payment_method)
returns void language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); sale public.sales;
begin
  select * into sale from public.sales where id = p_sale_id for update;
  if not found then raise exception 'Sale not found'; end if;
  perform public.check_branch(s, sale.branch_id);
  if sale.status::text <> 'awaiting_payment' then raise exception 'This sale is not waiting for an online payment'; end if;
  if p_method::text = 'online' then raise exception 'Choose how the customer paid at the counter'; end if;
  if exists (select 1 from public.payments where sale_id = sale.id and status = 'paid') then
    raise exception 'This sale is already paid online';
  end if;
  update public.payments set status = 'cancelled' where sale_id = sale.id and status = 'pending';
  update public.sales set payment_method = p_method where id = sale.id;
  perform public.complete_sale_internal(sale.id);
  perform public.log_audit(s.id, 'pay_at_counter_instead', 'sale', sale.id, jsonb_build_object('method', p_method));
end $$;

-- ---------- Staff accounts ----------
create or replace function public.assert_owner() returns void
language plpgsql stable security definer set search_path = public as $$
declare s public.staff := public.require_staff();
begin
  if s.role <> 'owner' then raise exception 'Only the owner can manage staff' using errcode = '42501'; end if;
end $$;

create or replace function public.check_staff_shape(p_role public.staff_role, p_branch_id uuid, p_max_discount_sen integer)
returns void language plpgsql stable set search_path = public as $$
begin
  if p_role in ('manager', 'counter') and p_branch_id is null then raise exception 'Choose a branch for this staff member'; end if;
  if p_branch_id is not null and not exists (select 1 from public.branches where id = p_branch_id) then raise exception 'Branch not found'; end if;
  if p_max_discount_sen is not null and p_max_discount_sen < 0 then raise exception 'Discount limit cannot be negative'; end if;
end $$;

-- Server only: called right after the staff-admin function creates the login.
create or replace function public.admin_create_staff_row(
  p_id uuid, p_full_name text, p_role public.staff_role, p_branch_id uuid, p_max_discount_sen integer, p_created_by uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if length(trim(coalesce(p_full_name, ''))) < 2 then raise exception 'Name is too short'; end if;
  perform public.check_staff_shape(p_role, p_branch_id, p_max_discount_sen);
  insert into public.staff (id, full_name, role, branch_id, max_discount_sen)
  values (p_id, trim(p_full_name), p_role,
          case when p_role = 'owner' then null else p_branch_id end,
          case when p_role = 'manager' then coalesce(p_max_discount_sen, 0) end);
  perform public.log_audit(p_created_by, 'create_staff', 'staff', p_id, jsonb_build_object('role', p_role));
end $$;

-- Owner: change a staff member's name, role, branch, discount limit or access.
create or replace function public.update_staff(
  p_staff_id uuid, p_full_name text, p_role public.staff_role, p_branch_id uuid, p_max_discount_sen integer, p_active boolean)
returns void language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); t public.staff;
begin
  perform public.assert_owner();
  select * into t from public.staff where id = p_staff_id for update;
  if not found then raise exception 'Staff member not found'; end if;
  if t.id = s.id and (p_role <> 'owner' or not p_active) then
    raise exception 'You cannot remove your own owner access';
  end if;
  if t.role = 'owner' and (p_role <> 'owner' or not p_active)
     and not exists (select 1 from public.staff where role = 'owner' and active and id <> t.id) then
    raise exception 'There must always be at least one active owner';
  end if;
  if length(trim(coalesce(p_full_name, ''))) < 2 then raise exception 'Name is too short'; end if;
  perform public.check_staff_shape(p_role, p_branch_id, p_max_discount_sen);
  update public.staff set
    full_name = trim(p_full_name), role = p_role,
    branch_id = case when p_role = 'owner' then null else p_branch_id end,
    max_discount_sen = case when p_role = 'manager' then coalesce(p_max_discount_sen, 0) end,
    approval_pin_hash = case when p_role = 'counter' then null else approval_pin_hash end,
    active = p_active
  where id = t.id;
  perform public.log_audit(s.id, 'update_staff', 'staff', t.id,
    jsonb_build_object('role', p_role, 'active', p_active, 'max_discount_sen', p_max_discount_sen));
end $$;

-- Owner: clear a manager's PIN so they set a new one (forgotten PIN).
create or replace function public.reset_staff_pin(p_staff_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff();
begin
  perform public.assert_owner();
  update public.staff set approval_pin_hash = null where id = p_staff_id;
  if not found then raise exception 'Staff member not found'; end if;
  perform public.log_audit(s.id, 'reset_pin', 'staff', p_staff_id);
end $$;

-- Who has an approval PIN set (no hashes leave the database).
create or replace function public.staff_pin_status() returns table (staff_id uuid, has_pin boolean)
language sql stable security definer set search_path = public as $$
  select id, approval_pin_hash is not null from public.staff where public.is_staff()
$$;

-- ---------- Access ----------
revoke all on function
  public.start_online_payment(uuid, text), public.attach_checkout(uuid, text, text),
  public.record_payment_event(text, text, text, text, integer, text, jsonb),
  public.pay_at_counter_instead(uuid, public.payment_method),
  public.assert_owner(), public.check_staff_shape(public.staff_role, uuid, integer),
  public.admin_create_staff_row(uuid, text, public.staff_role, uuid, integer, uuid),
  public.update_staff(uuid, text, public.staff_role, uuid, integer, boolean),
  public.reset_staff_pin(uuid), public.staff_pin_status()
from public, anon, authenticated;

grant execute on function
  public.start_online_payment(uuid, text), public.pay_at_counter_instead(uuid, public.payment_method),
  public.assert_owner(), public.update_staff(uuid, text, public.staff_role, uuid, integer, boolean),
  public.reset_staff_pin(uuid), public.staff_pin_status()
to authenticated;

grant execute on function
  public.attach_checkout(uuid, text, text),
  public.record_payment_event(text, text, text, text, integer, text, jsonb),
  public.admin_create_staff_row(uuid, text, public.staff_role, uuid, integer, uuid)
to service_role;
