-- Marvel Autocare: importing customers, cars and package balances from the old SIS POS.
--
-- The owner uploads one flat sheet (one row per customer package, or per car for
-- customers without a package). import_legacy() checks every row and either
-- reports what would happen (p_commit = false, the default: nothing is saved)
-- or saves it (p_commit = true). A bad row never blocks the good ones, and the
-- same file can be run again safely: rows already imported are skipped.

-- Customers brought over from the old system have not seen the new privacy
-- notice yet. Staff confirm it at their next visit.
alter table public.customers
  add column consent_source text not null default 'counter'
  check (consent_source in ('counter', 'legacy_import'));

create index if not exists customer_packages_legacy_ref on public.customer_packages (legacy_ref) where legacy_ref is not null;

-- Accepts 2026-12-31, 31/12/2026, 31-12-2026 or 31.12.2026. Blank means no expiry.
create or replace function public.parse_legacy_date(p text) returns date
language plpgsql immutable set search_path = public as $$
declare t text := trim(coalesce(p, ''));
begin
  if t = '' then return null; end if;
  if t ~ '^\d{4}-\d{1,2}-\d{1,2}$' then return to_date(t, 'YYYY-MM-DD'); end if;
  if t ~ '^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$' then return to_date(regexp_replace(t, '[.-]', '/', 'g'), 'DD/MM/YYYY'); end if;
  raise exception 'date "%" not understood, use DD/MM/YYYY', t;
end $$;

create or replace function public.parse_legacy_int(p text, p_field text) returns integer
language plpgsql immutable set search_path = public as $$
declare t text := trim(coalesce(p, ''));
begin
  if t = '' then return null; end if;
  if t !~ '^\d{1,5}$' then raise exception '% "%" is not a whole number', p_field, t; end if;
  return t::integer;
end $$;

create or replace function public.legacy_body_type(p text) returns public.body_type
language sql immutable set search_path = public as $$
  select case
    when lower(coalesce(p, '')) ~ 'sedan|saloon' then 'sedan'::public.body_type
    when lower(coalesce(p, '')) ~ 'suv|4x4|4wd' then 'suv'
    when lower(coalesce(p, '')) ~ 'mpv|van' then 'mpv'
    when lower(coalesce(p, '')) ~ 'hatch' then 'hatchback'
    else 'other' end
$$;

create or replace function public.legacy_car_rule(p text) returns public.car_rule
language sql immutable set search_path = public as $$
  select case when lower(coalesce(p, '')) ~ 'one|named|single|1 car|fixed'
    then 'one_named_car'::public.car_rule else 'any_registered_car' end
$$;

-- p_rows: [{"customer_ref","name","phone","plate","car_model","body_type",
--           "package_name","total_uses","uses_left","expiry_date","car_rule","package_ref"}, ...]
-- Only name and phone are required. Returns a summary and one result per row.
create or replace function public.import_legacy(p_branch_id uuid, p_rows jsonb, p_commit boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.staff := public.require_staff();
  r jsonb; i integer := 0;
  v_name text; v_phone text; v_plate text; v_cust uuid; v_existing_name text;
  v_veh uuid; v_owner uuid; v_pkg text; v_total integer; v_left integer; v_exp date;
  v_rule public.car_rule; v_ref text;
  row_new_cust boolean; row_existing_cust boolean; row_new_veh boolean; row_new_pkg boolean;
  v_status text; v_notes text[];
  out_rows jsonb := '[]'::jsonb;
  new_custs uuid[] := '{}'; existing_custs uuid[] := '{}';
  n_veh integer := 0; n_pkg integer := 0; n_uses integer := 0; n_skip integer := 0; n_err integer := 0; n_warn integer := 0;
  v_summary jsonb;
begin
  if s.role <> 'owner' then
    raise exception 'Only the owner can import data' using errcode = '42501';
  end if;
  if not exists (select 1 from public.branches where id = p_branch_id) then raise exception 'Branch not found'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'Nothing to import';
  end if;
  if jsonb_array_length(p_rows) > 20000 then raise exception 'Too many rows in one go (max 20,000)'; end if;

  begin  -- everything below is undone at the end of a check (p_commit = false)
    for r in select * from jsonb_array_elements(p_rows) loop
      i := i + 1; v_notes := '{}'; v_status := 'imported';
      row_new_cust := false; row_existing_cust := false; row_new_veh := false; row_new_pkg := false;
      begin  -- one row: an error undoes this row only
        v_name := nullif(regexp_replace(trim(coalesce(r->>'name', '')), '\s+', ' ', 'g'), '');
        v_phone := public.normalize_phone(r->>'phone');
        v_plate := nullif(public.normalize_plate(r->>'plate'), '');
        if v_name is null then raise exception 'name is empty'; end if;
        if v_phone !~ '^0[0-9]{8,10}$' then
          raise exception 'phone "%" is not a valid Malaysian number', coalesce(r->>'phone', '');
        end if;
        if v_plate is not null and v_plate !~ '^[A-Z0-9]{2,12}$' then
          raise exception 'car plate "%" is not valid', r->>'plate';
        end if;

        -- Customer: matched by phone number.
        select id, full_name into v_cust, v_existing_name from public.customers where phone = v_phone;
        if found then
          if not (v_cust = any(new_custs)) then row_existing_cust := true; end if;
          if lower(v_existing_name) <> lower(v_name) then
            v_notes := v_notes || format('phone %s already belongs to %s, added there', v_phone, v_existing_name);
          end if;
        else
          insert into public.customers (full_name, phone, consent_at, consent_source, home_branch_id, created_by, legacy_ref)
          values (v_name, v_phone, now(), 'legacy_import', p_branch_id, s.id, nullif(trim(coalesce(r->>'customer_ref', '')), ''))
          returning id into v_cust;
          row_new_cust := true;
        end if;

        -- Car: matched by plate.
        v_veh := null;
        if v_plate is not null then
          select id, customer_id into v_veh, v_owner from public.vehicles where plate = v_plate;
          if found and v_owner <> v_cust then
            raise exception 'car plate % already belongs to another customer', v_plate;
          elsif not found then
            insert into public.vehicles (customer_id, plate, brand_model, body_type)
            values (v_cust, v_plate, nullif(trim(coalesce(r->>'car_model', '')), ''), public.legacy_body_type(r->>'body_type'))
            returning id into v_veh;
            row_new_veh := true;
          end if;
        end if;

        -- Package balance.
        v_pkg := nullif(trim(coalesce(r->>'package_name', '')), '');
        if v_pkg is not null then
          v_total := public.parse_legacy_int(r->>'total_uses', 'total uses');
          v_left := public.parse_legacy_int(r->>'uses_left', 'uses left');
          if v_total is null or v_total < 1 then raise exception 'total uses must be 1 or more'; end if;
          if v_left is null then raise exception 'uses left is empty'; end if;
          if v_left > v_total then raise exception 'uses left (%) is more than total uses (%)', v_left, v_total; end if;
          v_exp := public.parse_legacy_date(r->>'expiry_date');
          v_rule := public.legacy_car_rule(r->>'car_rule');
          if v_rule = 'one_named_car' and v_veh is null then
            raise exception 'a one-car package needs the car plate';
          end if;
          v_ref := coalesce(nullif(trim(coalesce(r->>'package_ref', '')), ''),
                            'auto:' || md5(concat_ws('|', v_phone, v_plate, lower(v_pkg), v_total, v_left, v_exp)));
          if v_left = 0 then
            v_notes := array_append(v_notes, 'package used up, not brought over');
          elsif exists (select 1 from public.customer_packages where legacy_ref = v_ref) then
            v_notes := array_append(v_notes, 'package already imported, skipped');
          else
            if v_exp is not null and v_exp < (now() at time zone 'Asia/Kuala_Lumpur')::date then
              v_notes := v_notes || format('package expired on %s, imported as expired', to_char(v_exp, 'DD Mon YYYY'));
            end if;
            insert into public.customer_packages
              (customer_id, package_type_id, name, car_rule, vehicle_id, uses_total, uses_remaining, expires_at, branch_id, legacy_ref)
            values
              (v_cust, null, v_pkg, v_rule, case when v_rule = 'one_named_car' then v_veh end, v_total, v_left,
               case when v_exp is not null then ((v_exp + 1)::timestamp at time zone 'Asia/Kuala_Lumpur') - interval '1 second' end,
               p_branch_id, v_ref);
            row_new_pkg := true;
          end if;
        end if;

        -- Reached only when the whole row worked.
        if row_new_cust then new_custs := new_custs || v_cust; end if;
        if row_existing_cust and not (v_cust = any(existing_custs)) then existing_custs := existing_custs || v_cust; end if;
        if row_new_veh then n_veh := n_veh + 1; end if;
        if row_new_pkg then n_pkg := n_pkg + 1; n_uses := n_uses + v_left; end if;
        if not (row_new_cust or row_new_veh or row_new_pkg) then v_status := 'skipped'; n_skip := n_skip + 1; end if;
        if array_length(v_notes, 1) > 0 then n_warn := n_warn + 1; end if;
      exception when others then
        v_status := 'error'; v_notes := array[sqlerrm]; n_err := n_err + 1;
      end;
      out_rows := out_rows || jsonb_build_object('row', i, 'status', v_status,
        'name', r->>'name', 'phone', r->>'phone', 'plate', r->>'plate', 'package', r->>'package_name',
        'notes', to_jsonb(v_notes));
    end loop;

    v_summary := jsonb_build_object(
      'rows', i, 'customers_new', coalesce(array_length(new_custs, 1), 0),
      'customers_existing', coalesce(array_length(existing_custs, 1), 0),
      'cars_new', n_veh, 'packages_new', n_pkg, 'washes_carried_over', n_uses,
      'skipped', n_skip, 'errors', n_err, 'with_notes', n_warn);

    if not coalesce(p_commit, false) then
      raise exception 'check only' using errcode = 'MVCHK';
    end if;
    perform public.log_audit(s.id, 'import_legacy', 'branch', p_branch_id, v_summary);
  exception when sqlstate 'MVCHK' then
    null;  -- a check: every change above is undone, the results stay
  end;

  return jsonb_build_object('committed', coalesce(p_commit, false), 'summary', v_summary, 'rows', out_rows);
end $$;

-- Staff confirm the privacy notice with an imported customer at their next visit.
create or replace function public.confirm_consent(p_customer_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff();
begin
  update public.customers set consent_at = now(), consent_source = 'counter' where id = p_customer_id;
  if not found then raise exception 'Customer not found'; end if;
  perform public.log_audit(s.id, 'confirm_consent', 'customer', p_customer_id);
end $$;

revoke all on function
  public.parse_legacy_date(text), public.parse_legacy_int(text, text),
  public.legacy_body_type(text), public.legacy_car_rule(text),
  public.import_legacy(uuid, jsonb, boolean), public.confirm_consent(uuid)
from public, anon, authenticated;
grant execute on function public.import_legacy(uuid, jsonb, boolean), public.confirm_consent(uuid) to authenticated;
