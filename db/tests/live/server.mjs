// Live-mode test harness: real Postgres (PGlite) with the Marvel migrations,
// served over the Postgres wire protocol so PostgREST (Supabase's API layer) can use it.
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { readFileSync, readdirSync } from 'node:fs'
const DB = process.env.MARVEL_DB ?? new URL('../..', import.meta.url).pathname.replace(/\/$/, '')
const db = await PGlite.create({ extensions: { pgcrypto } })
await db.exec(readFileSync(`${DB}/tests/supabase_stubs.sql`, 'utf8'))
for (const f of readdirSync(`${DB}/supabase/migrations`).sort()) await db.exec(readFileSync(`${DB}/supabase/migrations/${f}`, 'utf8'))
const HQ = '00000000-0000-0000-0000-0000000000b1', OWNER = '00000000-0000-0000-0000-00000000000a', MGR = '00000000-0000-0000-0000-00000000000b', CNT = '00000000-0000-0000-0000-00000000000c'
await db.exec(`
  insert into auth.users (id) values ('${OWNER}'), ('${MGR}'), ('${CNT}');
  insert into public.branches (id, code, name, is_hq) values ('${HQ}', 'HQ', 'HQ', true);
  insert into public.staff (id, full_name, role, branch_id, max_discount_sen) values
    ('${OWNER}', 'Dennis (owner)', 'owner', null, null), ('${MGR}', 'Manager', 'manager', '${HQ}', 5000), ('${CNT}', 'Counter', 'counter', '${HQ}', null);
  update public.staff set approval_pin_hash = extensions.crypt('2468', extensions.gen_salt('bf', 4)) where id = '${MGR}';
  insert into public.package_types (id, name, uses_total, price_sen, validity_days, car_rule) values
    ('00000000-0000-0000-0000-00000000a001', 'Wash 10', 10, 65000, 365, 'any_registered_car'),
    ('00000000-0000-0000-0000-00000000a002', 'Polish 2', 2, 52000, 365, 'one_named_car');
  insert into public.services (id, name, price_sen) values ('00000000-0000-0000-0000-00000000a003', 'Single wash', 8000);
  insert into public.promotions (title, details, starts_on, ends_on) values ('Year-end promo', 'Free interior with any package', current_date, current_date + 30);
  -- PostgREST logs in as postgres and switches to the role in the token
  grant anon, authenticated, service_role to postgres;
  -- test-only helper: stands in for Supabase Auth creating a login
  create function public.test_make_auth_user(p_id uuid) returns void language sql security definer as $f$ insert into auth.users (id) values (p_id) $f$;
  grant execute on function public.test_make_auth_user(uuid) to service_role;
`)
const server = new PGLiteSocketServer({ db, port: 5433, host: '127.0.0.1' })
await server.start()
console.log('db ready on 5433')
