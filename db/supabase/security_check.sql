-- Marvel Autocare security check. Run in the Supabase SQL Editor after every
-- deployment. Every row it returns is a problem to fix; no rows = all good.
-- The test suite runs the same query and fails if it returns anything.
with
public_tables as (
  select c.oid, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
),
public_functions as (
  select p.oid, p.proname, p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind = 'f'
),
-- functions the public (no login) may call
anon_allowed(name) as (values ('customer_page'), ('submit_review'), ('set_marketing_preference'), ('customer_chat'),
  ('customer_send_message'), ('customer_shop'), ('customer_purchases')),
-- internal functions no signed-in user may call directly
internal(name) as (values
  ('complete_sale_internal'), ('decide_as'), ('log_audit'), ('attach_checkout'), ('record_payment_event'),
  ('admin_create_staff_row'), ('check_staff_shape'), ('parse_legacy_date'), ('parse_legacy_int'),
  ('legacy_body_type'), ('legacy_car_rule'), ('next_campaign_batch'), ('record_campaign_result'),
  ('record_sighting'), ('customer_buy_package'))
select 'table without row-level security' as problem, t.relname as object
from public_tables t join pg_class c on c.oid = t.oid where not c.relrowsecurity
union all
select 'table readable or writable without login', relname
from public_tables where has_table_privilege('anon', oid, 'select, insert, update, delete')
union all
select 'function callable without login', proname
from public_functions where has_function_privilege('anon', oid, 'execute') and proname not in (select name from anon_allowed)
union all
select 'internal function callable by staff', proname
from public_functions where has_function_privilege('authenticated', oid, 'execute') and proname in (select name from internal)
union all
select 'privileged function without a fixed search_path', proname
from public_functions where prosecdef and not exists (select 1 from unnest(coalesce(proconfig, '{}')) cfg where cfg like 'search_path=%')
union all
select 'staff PIN hashes readable by staff', 'staff.approval_pin_hash'
where has_column_privilege('authenticated', 'public.staff', 'approval_pin_hash', 'select')
union all
select 'audit log writable by staff', 'audit_log'
where has_table_privilege('authenticated', 'public.audit_log', 'insert, update, delete')
union all
select 'customer balances writable by staff directly', 'customer_packages'
where has_table_privilege('authenticated', 'public.customer_packages', 'insert, update, delete')
union all
select 'chat, campaigns or camera records writable directly', t
from unnest(array['chat_messages', 'campaign_recipients', 'vehicle_sightings', 'job_photos', 'payments']) t
where has_table_privilege('authenticated', 'public.' || t, 'insert, update, delete')
order by 1, 2;
