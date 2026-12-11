-- Marvel Autocare, Phase 1: business rules
-- All writes go through these functions, so prices, balances and approvals
-- cannot be changed from the app directly. They run as the table owner
-- (security definer) and check the caller's role themselves.

-- ---------- Who is calling ----------
create or replace function public.require_staff() returns public.staff
language plpgsql stable security definer set search_path = public as $$
declare s public.staff;
begin
  select * into s from public.staff where id = auth.uid() and active;
  if not found then
    raise exception 'Not signed in as active staff' using errcode = '42501';
  end if;
  return s;
end $$;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff where id = auth.uid() and active)
$$;

create or replace function public.my_role() returns public.staff_role
language sql stable security definer set search_path = public as $$
  select role from public.staff where id = auth.uid() and active
$$;

create or replace function public.my_branch() returns uuid
language sql stable security definer set search_path = public as $$
  select branch_id from public.staff where id = auth.uid() and active
$$;

create or replace function public.check_branch(s public.staff, p_branch uuid) returns void
language plpgsql stable as $$
begin
  if p_branch is null then
    raise exception 'Branch is required';
  end if;
  if s.role <> 'owner' and s.branch_id is distinct from p_branch then
    raise exception 'You can only work in your own branch' using errcode = '42501';
  end if;
end $$;

create or replace function public.log_audit(p_actor uuid, p_action text, p_entity text, p_entity_id uuid, p_details jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.audit_log (actor, action, entity, entity_id, details)
  values (p_actor, p_action, p_entity, p_entity_id, coalesce(p_details, '{}'::jsonb))
$$;

-- ---------- Customers and cars ----------
create or replace function public.register_customer(
  p_branch_id uuid, p_full_name text, p_phone text, p_plate text,
  p_brand_model text, p_body_type public.body_type, p_consent boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); v_customer uuid; v_phone text := public.normalize_phone(p_phone);
begin
  perform public.check_branch(s, p_branch_id);
  if not coalesce(p_consent, false) then
    raise exception 'The customer must accept the privacy notice first';
  end if;
  if exists (select 1 from public.customers where phone = v_phone) then
    raise exception 'Phone number % is already registered', v_phone using errcode = '23505';
  end if;
  if exists (select 1 from public.vehicles where plate = public.normalize_plate(p_plate)) then
    raise exception 'Car plate % is already registered', public.normalize_plate(p_plate) using errcode = '23505';
  end if;
  insert into public.customers (full_name, phone, consent_at, home_branch_id, created_by)
  values (trim(p_full_name), v_phone, now(), p_branch_id, s.id)
  returning id into v_customer;
  insert into public.vehicles (customer_id, plate, brand_model, body_type)
  values (v_customer, public.normalize_plate(p_plate), nullif(trim(p_brand_model), ''), coalesce(p_body_type, 'other'));
  perform public.log_audit(s.id, 'register_customer', 'customer', v_customer, jsonb_build_object('branch', p_branch_id));
  return v_customer;
end $$;

-- Counter staff adding a car to a customer who already holds an
-- "any registered car" package needs a manager's approval: the car stays
-- inactive until then. Managers and the owner add cars directly.
create or replace function public.add_vehicle(
  p_branch_id uuid, p_customer_id uuid, p_plate text, p_brand_model text,
  p_body_type public.body_type, p_reason text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); v_vehicle uuid; v_needs_approval boolean;
begin
  perform public.check_branch(s, p_branch_id);
  if not exists (select 1 from public.customers where id = p_customer_id) then
    raise exception 'Customer not found';
  end if;
  v_needs_approval := s.role = 'counter' and exists (
    select 1 from public.customer_packages
    where customer_id = p_customer_id and car_rule = 'any_registered_car'
      and uses_remaining > 0 and (expires_at is null or expires_at > now()));
  if v_needs_approval and (p_reason is null or length(trim(p_reason)) < 3) then
    raise exception 'A reason is needed: adding this car lets it use the customer''s packages';
  end if;
  insert into public.vehicles (customer_id, plate, brand_model, body_type, active)
  values (p_customer_id, public.normalize_plate(p_plate), nullif(trim(p_brand_model), ''), coalesce(p_body_type, 'other'), not v_needs_approval)
  returning id into v_vehicle;
  if v_needs_approval then
    insert into public.approval_requests (kind, branch_id, vehicle_id, reason, requested_by)
    values ('add_car', p_branch_id, v_vehicle, trim(p_reason), s.id);
  end if;
  perform public.log_audit(s.id, 'add_vehicle', 'vehicle', v_vehicle, jsonb_build_object('pending_approval', v_needs_approval));
  return v_vehicle;
end $$;

-- ---------- Using a package ----------
create or replace function public.use_package(p_branch_id uuid, p_customer_package_id uuid, p_vehicle_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); p public.customer_packages; v public.vehicles;
begin
  perform public.check_branch(s, p_branch_id);
  -- Lock the package row so two counters cannot use the last wash at the same time.
  select * into p from public.customer_packages where id = p_customer_package_id for update;
  if not found then raise exception 'Package not found'; end if;
  select * into v from public.vehicles where id = p_vehicle_id;
  if not found or v.customer_id <> p.customer_id then
    raise exception 'This car is not registered to the package owner';
  end if;
  if not v.active then raise exception 'This car is waiting for manager approval'; end if;
  if p.car_rule = 'one_named_car' and p.vehicle_id <> v.id then
    raise exception 'This package can only be used on its named car';
  end if;
  if p.expires_at is not null and p.expires_at <= now() then
    raise exception 'This package expired on %', to_char(p.expires_at at time zone 'Asia/Kuala_Lumpur', 'DD Mon YYYY');
  end if;
  if p.uses_remaining <= 0 then raise exception 'No uses left on this package'; end if;
  update public.customer_packages set uses_remaining = uses_remaining - 1 where id = p.id;
  insert into public.package_usages (customer_package_id, vehicle_id, branch_id, staff_id, balance_after)
  values (p.id, v.id, p_branch_id, s.id, p.uses_remaining - 1);
  perform public.log_audit(s.id, 'use_package', 'customer_package', p.id,
    jsonb_build_object('vehicle', v.plate, 'balance_after', p.uses_remaining - 1));
  return p.uses_remaining - 1;
end $$;

-- ---------- Selling ----------
create or replace function public.complete_sale_internal(p_sale_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare sale public.sales; it record; i integer;
begin
  select * into sale from public.sales where id = p_sale_id for update;
  if not found or sale.status <> 'pending_approval' then
    raise exception 'This sale is not open';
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

-- p_items: [{"type":"package"|"service","id":"<uuid>","qty":1}, ...]
-- Prices always come from the price list. A discount needs a reason; counter
-- staff wait for a manager, managers apply up to their own limit, the owner any amount.
create or replace function public.create_sale(
  p_branch_id uuid, p_customer_id uuid, p_vehicle_id uuid, p_items jsonb,
  p_payment_method public.payment_method, p_discount_sen integer default 0, p_reason text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  s public.staff := public.require_staff();
  v_sale uuid; v_subtotal integer := 0; v_item jsonb; v_qty integer; v_price integer; v_name text;
  v_rule public.car_rule; v_has_package boolean := false; v_discount integer := coalesce(p_discount_sen, 0);
  v_self_approve boolean;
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

  insert into public.sales (branch_id, customer_id, vehicle_id, staff_id, status, subtotal_sen, discount_sen, payment_method)
  values (p_branch_id, p_customer_id, p_vehicle_id, s.id, 'pending_approval', 0, 0, p_payment_method)
  returning id into v_sale;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_qty := coalesce((v_item->>'qty')::integer, 1);
    if v_item->>'type' = 'package' then
      select name, price_sen, car_rule into v_name, v_price, v_rule
      from public.package_types where id = (v_item->>'id')::uuid and active;
      if not found then raise exception 'Package is not on sale'; end if;
      if p_customer_id is null then raise exception 'Packages can only be sold to a registered customer'; end if;
      if v_rule = 'one_named_car' and p_vehicle_id is null then
        raise exception '% is for one named car: choose the car first', v_name;
      end if;
      v_has_package := true;
      insert into public.sale_items (sale_id, item_type, package_type_id, description, list_price_sen, quantity)
      values (v_sale, 'package', (v_item->>'id')::uuid, v_name, v_price, v_qty);
    elsif v_item->>'type' = 'service' then
      select name, price_sen into v_name, v_price
      from public.services where id = (v_item->>'id')::uuid and active;
      if not found then raise exception 'Service is not on the price list'; end if;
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
    jsonb_build_object('subtotal_sen', v_subtotal, 'discount_sen', v_discount, 'has_package', v_has_package));
  return v_sale;
end $$;

-- Counter staff can drop a pending discount and sell at list price.
create or replace function public.sell_at_list_price(p_sale_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); sale public.sales;
begin
  select * into sale from public.sales where id = p_sale_id for update;
  if not found then raise exception 'Sale not found'; end if;
  perform public.check_branch(s, sale.branch_id);
  if sale.status <> 'pending_approval' then raise exception 'Only a sale waiting for approval can change'; end if;
  update public.approval_requests set status = 'cancelled', decided_by = s.id, decided_at = now()
  where sale_id = p_sale_id and status in ('pending', 'declined');
  update public.sales set discount_sen = 0 where id = p_sale_id;
  perform public.complete_sale_internal(p_sale_id);
  perform public.log_audit(s.id, 'sell_at_list_price', 'sale', p_sale_id);
end $$;

-- ---------- Approvals ----------
create or replace function public.decide_as(d public.staff, p_request_id uuid, p_approve boolean, p_note text)
returns public.approval_status language plpgsql security definer set search_path = public as $$
declare r public.approval_requests; v_status public.approval_status;
begin
  if d.role not in ('owner', 'manager') then
    raise exception 'Only a manager or the owner can approve' using errcode = '42501';
  end if;
  select * into r from public.approval_requests where id = p_request_id for update;
  if not found then raise exception 'Request not found'; end if;
  perform public.check_branch(d, r.branch_id);
  if r.status <> 'pending' then raise exception 'This request was already decided'; end if;
  if d.role = 'manager' and r.requested_by = d.id then
    raise exception 'You cannot approve your own request';
  end if;
  if p_approve and r.kind = 'discount' and d.role = 'manager' and r.amount_sen > coalesce(d.max_discount_sen, 0) then
    raise exception 'This discount is above your limit; the owner must approve it';
  end if;

  v_status := case when p_approve then 'approved'::public.approval_status else 'declined' end;
  update public.approval_requests
  set status = v_status, decided_by = d.id, decided_at = now(), decision_note = nullif(trim(p_note), '')
  where id = r.id;

  if p_approve then
    if r.kind = 'discount' then
      perform public.complete_sale_internal(r.sale_id);
    elsif r.kind = 'add_car' then
      update public.vehicles set active = true where id = r.vehicle_id;
    elsif r.kind = 'car_change' then
      update public.customer_packages set vehicle_id = r.vehicle_id where id = r.customer_package_id;
    end if;
  end if;
  perform public.log_audit(d.id, 'decide_' || r.kind::text, 'approval_request', r.id, jsonb_build_object('approved', p_approve));
  return v_status;
end $$;

-- Manager or owner deciding from their own phone.
create or replace function public.decide_approval(p_request_id uuid, p_approve boolean, p_note text default null)
returns public.approval_status language plpgsql security definer set search_path = public, extensions as $$
begin
  return public.decide_as(public.require_staff(), p_request_id, p_approve, p_note);
end $$;

-- Manager or owner entering their PIN on the counter screen.
-- Returns 'approved', 'declined' or 'wrong_pin'. A wrong PIN is returned, not
-- raised, so the failed attempt stays logged. Five wrong PINs in 10 minutes
-- lock that manager's PIN for 10 minutes.
create or replace function public.approve_with_pin(p_request_id uuid, p_manager_id uuid, p_pin text, p_approve boolean default true)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare s public.staff := public.require_staff(); m public.staff; v_fails integer;
begin
  select * into m from public.staff where id = p_manager_id and active;
  if not found or m.role not in ('owner', 'manager') or m.approval_pin_hash is null then
    raise exception 'That person cannot approve with a PIN';
  end if;
  select count(*) into v_fails from public.audit_log
  where action = 'pin_failed' and entity_id = m.id and at > now() - interval '10 minutes';
  if v_fails >= 5 then raise exception 'Too many wrong PINs. Try again in 10 minutes'; end if;
  if crypt(coalesce(p_pin, ''), m.approval_pin_hash) <> m.approval_pin_hash then
    perform public.log_audit(s.id, 'pin_failed', 'staff', m.id);
    return 'wrong_pin';
  end if;
  return public.decide_as(m, p_request_id, p_approve, 'Approved with PIN at the counter')::text;
end $$;

create or replace function public.set_my_approval_pin(p_pin text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare s public.staff := public.require_staff();
begin
  if s.role not in ('owner', 'manager') then raise exception 'Only managers and the owner have a PIN'; end if;
  if p_pin !~ '^[0-9]{4,6}$' then raise exception 'PIN must be 4 to 6 digits'; end if;
  update public.staff set approval_pin_hash = crypt(p_pin, gen_salt('bf', 10)) where id = s.id;
  perform public.log_audit(s.id, 'set_pin', 'staff', s.id);
end $$;

create or replace function public.request_car_change(p_branch_id uuid, p_customer_package_id uuid, p_new_vehicle_id uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); p public.customer_packages; v_req uuid;
begin
  perform public.check_branch(s, p_branch_id);
  select * into p from public.customer_packages where id = p_customer_package_id;
  if not found then raise exception 'Package not found'; end if;
  if p.car_rule <> 'one_named_car' then raise exception 'This package already works on any registered car'; end if;
  if not exists (select 1 from public.vehicles where id = p_new_vehicle_id and customer_id = p.customer_id and active) then
    raise exception 'The new car must be an active car of the same customer';
  end if;
  insert into public.approval_requests (kind, branch_id, customer_package_id, vehicle_id, reason, requested_by)
  values ('car_change', p_branch_id, p.id, p_new_vehicle_id, trim(coalesce(p_reason, '')), s.id)
  returning id into v_req;
  if s.role in ('owner', 'manager') then
    -- managers and the owner record the change and apply it at once
    update public.approval_requests set status = 'approved', decided_by = s.id, decided_at = now() where id = v_req;
    update public.customer_packages set vehicle_id = p_new_vehicle_id where id = p.id;
  end if;
  perform public.log_audit(s.id, 'request_car_change', 'customer_package', p.id);
  return v_req;
end $$;

-- ---------- Search and reports ----------
create or replace function public.search_customers(p_query text)
returns table (customer_id uuid, full_name text, phone text, plates text[], active_packages integer)
language sql stable security invoker set search_path = public as $$
  with q as (select trim(coalesce(p_query, '')) as raw)
  select c.id, c.full_name, c.phone,
         array(select v.plate from public.vehicles v where v.customer_id = c.id order by v.created_at),
         (select count(*)::int from public.customer_packages cp
           where cp.customer_id = c.id and cp.uses_remaining > 0 and (cp.expires_at is null or cp.expires_at > now()))
  from public.customers c, q
  where length(q.raw) >= 2 and (
        exists (select 1 from public.vehicles v where v.customer_id = c.id and v.plate like '%' || public.normalize_plate(q.raw) || '%')
     or (length(public.normalize_phone(q.raw)) >= 4 and c.phone like '%' || public.normalize_phone(q.raw) || '%')
     or c.full_name ilike '%' || q.raw || '%')
  order by c.full_name
  limit 20
$$;

create or replace function public.report_daily(p_day date, p_branch_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s public.staff := public.require_staff(); v_from timestamptz; v_to timestamptz; v_branch uuid := p_branch_id; out jsonb;
begin
  if s.role not in ('owner', 'manager') then raise exception 'Reports are for managers and the owner' using errcode = '42501'; end if;
  if s.role = 'manager' then v_branch := s.branch_id; end if;
  v_from := (p_day::timestamp) at time zone 'Asia/Kuala_Lumpur';
  v_to := v_from + interval '1 day';
  select jsonb_build_object(
    'day', p_day,
    'branch_id', v_branch,
    'sales_received_sen', coalesce((select sum(total_sen) from public.sales
        where status = 'completed' and completed_at >= v_from and completed_at < v_to
          and (v_branch is null or branch_id = v_branch)), 0),
    'payments', coalesce((select count(*) from public.sales
        where status = 'completed' and completed_at >= v_from and completed_at < v_to
          and (v_branch is null or branch_id = v_branch)), 0),
    'by_method', coalesce((select jsonb_object_agg(payment_method, total) from (
        select payment_method, sum(total_sen) as total from public.sales
        where status = 'completed' and completed_at >= v_from and completed_at < v_to
          and (v_branch is null or branch_id = v_branch)
        group by payment_method) m), '{}'::jsonb),
    'packages_sold', coalesce((select count(*) from public.customer_packages cp
        where cp.sale_id is not null and cp.created_at >= v_from and cp.created_at < v_to
          and (v_branch is null or cp.branch_id = v_branch)), 0),
    'package_uses', coalesce((select count(*) from public.package_usages u
        where u.used_at >= v_from and u.used_at < v_to and (v_branch is null or u.branch_id = v_branch)), 0),
    'discounts_approved', coalesce((select count(*) from public.approval_requests r
        where r.kind = 'discount' and r.status = 'approved' and r.decided_at >= v_from and r.decided_at < v_to
          and (v_branch is null or r.branch_id = v_branch)), 0),
    'discounts_approved_sen', coalesce((select sum(amount_sen) from public.approval_requests r
        where r.kind = 'discount' and r.status = 'approved' and r.decided_at >= v_from and r.decided_at < v_to
          and (v_branch is null or r.branch_id = v_branch)), 0),
    'discounts_declined', coalesce((select count(*) from public.approval_requests r
        where r.kind = 'discount' and r.status = 'declined' and r.decided_at >= v_from and r.decided_at < v_to
          and (v_branch is null or r.branch_id = v_branch)), 0)
  ) into out;
  return out;
end $$;

-- ---------- Customer page (no login, personal link) ----------
create or replace function public.customer_page(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c public.customers;
begin
  if p_token is null or length(p_token) < 32 then return null; end if;
  select * into c from public.customers where page_token = p_token;
  if not found then return null; end if;
  return jsonb_build_object(
    'first_name', split_part(c.full_name, ' ', 1),
    'packages', coalesce((select jsonb_agg(jsonb_build_object(
        'name', cp.name, 'uses_remaining', cp.uses_remaining, 'uses_total', cp.uses_total,
        'expires_at', cp.expires_at, 'car_rule', cp.car_rule,
        'named_car', (select v.plate from public.vehicles v where v.id = cp.vehicle_id))
        order by cp.created_at)
      from public.customer_packages cp
      where cp.customer_id = c.id and cp.uses_remaining > 0 and (cp.expires_at is null or cp.expires_at > now())), '[]'::jsonb),
    'cars', coalesce((select jsonb_agg(v.plate order by v.created_at) from public.vehicles v
      where v.customer_id = c.id and v.active), '[]'::jsonb),
    'promotions', coalesce((select jsonb_agg(jsonb_build_object('title', p.title, 'details', p.details, 'ends_on', p.ends_on) order by p.ends_on)
      from public.promotions p
      where p.active and current_date between p.starts_on and p.ends_on), '[]'::jsonb));
end $$;

create or replace function public.submit_review(p_token text, p_rating integer, p_comment text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare c public.customers;
begin
  if p_token is null or length(p_token) < 32 then return false; end if;
  select * into c from public.customers where page_token = p_token;
  if not found then return false; end if;
  if (select count(*) from public.reviews where customer_id = c.id and created_at > now() - interval '1 day') >= 3 then
    raise exception 'Thanks, we already have your reviews for today';
  end if;
  insert into public.reviews (customer_id, rating, comment) values (c.id, p_rating, nullif(trim(p_comment), ''));
  return true;
end $$;

create or replace function public.reissue_page_token(p_customer_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); v_token text;
begin
  if s.role not in ('owner', 'manager') then raise exception 'Only a manager or the owner can reissue a link'; end if;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  update public.customers set page_token = v_token where id = p_customer_id;
  if not found then raise exception 'Customer not found'; end if;
  perform public.log_audit(s.id, 'reissue_page_token', 'customer', p_customer_id);
  return v_token;
end $$;
