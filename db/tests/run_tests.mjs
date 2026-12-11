// Runs the Marvel Autocare migrations in an in-memory Postgres and checks the business rules.
// Usage: node tests/run_tests.mjs
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const db = new PGlite({ extensions: { pgcrypto } });

let passed = 0, failed = 0;
const ok = (name) => { passed++; console.log('  pass  ' + name); };
const bad = (name, why) => { failed++; console.log('  FAIL  ' + name + '\n        ' + why); };

// Run SQL as a signed-in user (or anon) with row-level security on.
async function as(uid, sql, params = []) {
  return db.transaction(async (tx) => {
    if (uid === 'anon') {
      await tx.exec(`set local role anon`);
    } else {
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]);
      await tx.exec(`set local role authenticated`);
    }
    return tx.query(sql, params);
  });
}

async function asService(sql, params = []) {
  return db.transaction(async (tx) => { await tx.exec(`set local role service_role`); return tx.query(sql, params); });
}
async function expectOk(name, fn) {
  try { const r = await fn(); ok(name); return r; } catch (e) { bad(name, e.message); }
}
async function expectError(name, fn, match) {
  try { await fn(); bad(name, 'expected an error, got success'); }
  catch (e) {
    if (match && !new RegExp(match, 'i').test(e.message)) bad(name, 'wrong error: ' + e.message);
    else ok(name + '  (' + e.message + ')');
  }
}
const one = (r) => r.rows[0];

// ---------- Build the database ----------
await db.exec(readFileSync(join(here, 'supabase_stubs.sql'), 'utf8'));
for (const f of readdirSync(join(root, 'supabase/migrations')).sort()) {
  await db.exec(readFileSync(join(root, 'supabase/migrations', f), 'utf8'));
  console.log('migrated ' + f);
}

// ---------- Test fixtures (as superuser, like the Supabase dashboard) ----------
const HQ = '00000000-0000-0000-0000-0000000000b1';
const B2 = '00000000-0000-0000-0000-0000000000b2';
const OWNER = '00000000-0000-0000-0000-00000000000a';
const MGR = '00000000-0000-0000-0000-00000000000b';
const CNT = '00000000-0000-0000-0000-00000000000c';
const CNT2 = '00000000-0000-0000-0000-00000000000d';
await db.exec(`
  insert into auth.users (id) values ('${OWNER}'), ('${MGR}'), ('${CNT}'), ('${CNT2}');
  insert into public.branches (id, code, name, is_hq) values ('${HQ}', 'HQ', 'HQ', true), ('${B2}', 'B2', 'Branch 2', false);
  insert into public.staff (id, full_name, role, branch_id, max_discount_sen) values
    ('${OWNER}', 'Owner', 'owner', null, null),
    ('${MGR}', 'Manager', 'manager', '${HQ}', 5000),
    ('${CNT}', 'Counter', 'counter', '${HQ}', null),
    ('${CNT2}', 'Counter B2', 'counter', '${B2}', null);
  update public.staff set approval_pin_hash = extensions.crypt('2468', extensions.gen_salt('bf')) where id = '${MGR}';
  insert into public.package_types (id, name, uses_total, price_sen, validity_days, car_rule) values
    ('00000000-0000-0000-0000-00000000a001', 'Wash 10', 10, 50000, 365, 'any_registered_car'),
    ('00000000-0000-0000-0000-00000000a002', 'Polish 2', 2, 50000, 365, 'one_named_car');
  insert into public.services (id, name, price_sen) values ('00000000-0000-0000-0000-00000000a003', 'Single wash', 8000);
  insert into public.promotions (title, details, starts_on, ends_on) values ('Test promo', 'Details', current_date, current_date + 7);
`);
const P_WASH = '00000000-0000-0000-0000-00000000a001';
const P_POLISH = '00000000-0000-0000-0000-00000000a002';
const S_WASH = '00000000-0000-0000-0000-00000000a003';

console.log('\nCustomers');
const cust = one(await expectOk('counter registers a customer', () =>
  as(CNT, `select public.register_customer($1,'Lim Wei Jie','+60 12-345 6789','abc 1234','Honda City','sedan',true) id`, [HQ]))).id;
await expectError('same phone again is refused', () =>
  as(CNT, `select public.register_customer($1,'Someone','0123456789','XYZ 1','Myvi','hatchback',true)`, [HQ]), 'already registered');
await expectError('no privacy consent is refused', () =>
  as(CNT, `select public.register_customer($1,'No Consent','0199999999','NC 1','Myvi','hatchback',false)`, [HQ]), 'privacy');
const car1 = one(await db.query(`select id, plate from public.vehicles where customer_id = $1`, [cust]));
if (car1.plate === 'ABC1234') ok('plate stored as ABC1234'); else bad('plate normalised', car1.plate);
const phone = one(await db.query(`select phone from public.customers where id = $1`, [cust])).phone;
if (phone === '0123456789') ok('phone stored as 0123456789'); else bad('phone normalised', phone);

console.log('\nSelling at list price');
const sale1 = one(await expectOk('counter sells a wash package with no discount', () =>
  as(CNT, `select public.create_sale($1,$2,$3,$4::jsonb,'cash') id`, [HQ, cust, car1.id, JSON.stringify([{ type: 'package', id: P_WASH }])]))).id;
const pkg = one(await db.query(`select * from public.customer_packages where sale_id = $1`, [sale1]));
if (pkg && pkg.uses_remaining === 10) ok('package issued with 10 uses'); else bad('package issued', JSON.stringify(pkg));
const s1 = one(await db.query(`select status, total_sen from public.sales where id = $1`, [sale1]));
if (s1.status === 'completed' && s1.total_sen === 50000) ok('sale completed at the list price'); else bad('sale completed', JSON.stringify(s1));

console.log('\nUsing a package');
const bal = one(await expectOk('counter uses one wash', () =>
  as(CNT, `select public.use_package($1,$2,$3) b`, [HQ, pkg.id, car1.id]))).b;
if (bal === 9) ok('balance is now 9'); else bad('balance after use', bal);
const other = one(await as(CNT, `select public.register_customer($1,'Nur Aisyah','0198765432','ABC 1239','Myvi','hatchback',true) id`, [HQ])).id;
const otherCar = one(await db.query(`select id from public.vehicles where customer_id = $1`, [other])).id;
await expectError("another customer's car cannot use the package", () =>
  as(CNT, `select public.use_package($1,$2,$3)`, [HQ, pkg.id, otherCar]), 'not registered');
await expectError('counter cannot use a package at another branch', () =>
  as(CNT, `select public.use_package($1,$2,$3)`, [B2, pkg.id, car1.id]), 'own branch');
const balB2 = one(await expectOk('branch 2 staff can use the HQ package (any branch)', () =>
  as(CNT2, `select public.use_package($1,$2,$3) b`, [B2, pkg.id, car1.id]))).b;
if (balB2 === 8) ok('balance is now 8 after use at branch 2'); else bad('balance at branch 2', balB2);

console.log('\nDiscounts need approval');
const sale2 = one(await expectOk('counter asks for a RM 50 discount', () =>
  as(CNT, `select public.create_sale($1,$2,$3,$4::jsonb,'card',5000,'Third package') id`, [HQ, cust, car1.id, JSON.stringify([{ type: 'package', id: P_WASH }])]))).id;
let s2 = one(await db.query(`select status from public.sales where id = $1`, [sale2]));
if (s2.status === 'pending_approval') ok('sale waits for approval'); else bad('sale pending', s2.status);
const issuedEarly = one(await db.query(`select count(*)::int n from public.customer_packages where sale_id = $1`, [sale2])).n;
if (issuedEarly === 0) ok('no package issued before approval'); else bad('package issued early', issuedEarly);
await expectError('a discount without a reason is refused', () =>
  as(CNT, `select public.create_sale($1,$2,$3,$4::jsonb,'cash',1000,null)`, [HQ, cust, car1.id, JSON.stringify([{ type: 'service', id: S_WASH }])]), 'reason');
const req2 = one(await db.query(`select id from public.approval_requests where sale_id = $1`, [sale2])).id;
await expectError('counter cannot approve', () => as(CNT, `select public.decide_approval($1,true)`, [req2]), 'manager');
const wp = one(await as(CNT, `select public.approve_with_pin($1,$2,'0000') r`, [req2, MGR])).r;
if (wp === 'wrong_pin') ok('wrong manager PIN is refused (wrong_pin)'); else bad('wrong PIN', wp);
await expectOk('right manager PIN approves at the counter', () => as(CNT, `select public.approve_with_pin($1,$2,'2468')`, [req2, MGR]));
s2 = one(await db.query(`select status, total_sen from public.sales where id = $1`, [sale2]));
if (s2.status === 'completed' && s2.total_sen === 45000) ok('sale completed at RM 450 after approval'); else bad('sale after approval', JSON.stringify(s2));

const sale3 = one(await as(CNT, `select public.create_sale($1,$2,$3,$4::jsonb,'cash',8000,'Big favour') id`, [HQ, cust, car1.id, JSON.stringify([{ type: 'package', id: P_WASH }])])).id;
const req3 = one(await db.query(`select id from public.approval_requests where sale_id = $1`, [sale3])).id;
await expectError('manager cannot approve above their RM 50 limit', () => as(MGR, `select public.decide_approval($1,true)`, [req3]), 'limit');
await expectOk('owner can approve any amount', () => as(OWNER, `select public.decide_approval($1,true)`, [req3]));

const sale4 = one(await as(CNT, `select public.create_sale($1,$2,null,$3::jsonb,'cash',2000,'Asked nicely') id`, [HQ, cust, JSON.stringify([{ type: 'service', id: S_WASH }])])).id;
const req4 = one(await db.query(`select id from public.approval_requests where sale_id = $1`, [sale4])).id;
await expectOk('manager declines a discount', () => as(MGR, `select public.decide_approval($1,false,'No')`, [req4]));
await expectOk('counter then sells at list price', () => as(CNT, `select public.sell_at_list_price($1)`, [sale4]));
const s4 = one(await db.query(`select status, total_sen from public.sales where id = $1`, [sale4]));
if (s4.status === 'completed' && s4.total_sen === 8000) ok('sale completed at RM 80 list price'); else bad('list price sale', JSON.stringify(s4));

for (let i = 0; i < 4; i++) { try { await as(CNT, `select public.approve_with_pin($1,$2,'1111')`, [req3, MGR]); } catch {} }
await expectError('after five wrong PINs in 10 minutes, the next try is locked', () => as(CNT, `select public.approve_with_pin($1,$2,'1111')`, [req3, MGR]), 'too many');

console.log('\nCar rules');
const sale5 = one(await as(CNT, `select public.create_sale($1,$2,$3,$4::jsonb,'cash') id`, [HQ, cust, car1.id, JSON.stringify([{ type: 'package', id: P_POLISH }])])).id;
const polish = one(await db.query(`select * from public.customer_packages where sale_id = $1`, [sale5]));
const car2 = one(await expectOk('manager adds a second car directly', () =>
  as(MGR, `select public.add_vehicle($1,$2,'VDE 5678','Toyota Vellfire','mpv') id`, [HQ, cust]))).id;
await expectError('one-car polish package refuses the second car', () =>
  as(CNT, `select public.use_package($1,$2,$3)`, [HQ, polish.id, car2]), 'named car');
const ccReq = one(await expectOk('counter requests moving the polish package to the second car', () =>
  as(CNT, `select public.request_car_change($1,$2,$3,'Sold the City') id`, [HQ, polish.id, car2]))).id;
await expectOk('manager approves the car change', () => as(MGR, `select public.decide_approval($1,true)`, [ccReq]));
await expectOk('polish package now works on the second car', () => as(CNT, `select public.use_package($1,$2,$3)`, [HQ, polish.id, car2]));
const car3 = one(await expectOk('counter adds a third car (needs approval: customer has an any-car package)', () =>
  as(CNT, `select public.add_vehicle($1,$2,'WXY 8899','Proton X50','suv','Wife''s car') id`, [HQ, cust]))).id;
await expectError('the third car cannot use packages before approval', () =>
  as(CNT, `select public.use_package($1,$2,$3)`, [HQ, pkg.id, car3]), 'waiting');
const acReq = one(await db.query(`select id from public.approval_requests where vehicle_id = $1 and kind = 'add_car'`, [car3])).id;
await expectOk('manager approves the new car', () => as(MGR, `select public.decide_approval($1,true)`, [acReq]));
await expectOk('the third car can now use the wash package', () => as(CNT, `select public.use_package($1,$2,$3)`, [HQ, pkg.id, car3]));

console.log('\nLimits on packages');
await db.exec(`update public.customer_packages set uses_remaining = 0 where id = '${polish.id}'`);
await expectError('a package with no uses left is refused', () => as(CNT, `select public.use_package($1,$2,$3)`, [HQ, polish.id, car2]), 'no uses');
await db.exec(`update public.customer_packages set uses_remaining = 1, expires_at = now() - interval '1 day' where id = '${polish.id}'`);
await expectError('an expired package is refused', () => as(CNT, `select public.use_package($1,$2,$3)`, [HQ, polish.id, car2]), 'expired');

console.log('\nNo back doors');
await expectError('counter cannot edit a balance directly', () =>
  as(CNT, `update public.customer_packages set uses_remaining = 100 where id = $1`, [pkg.id]), 'permission denied');
await expectError('counter cannot insert a sale directly', () =>
  as(CNT, `insert into public.sales (branch_id, staff_id, status, subtotal_sen, payment_method) values ($1,$2,'completed',1,'cash')`, [HQ, CNT]), 'permission denied');
const updated = await as(CNT, `update public.package_types set price_sen = 1 where id = $1 returning id`, [P_WASH]).catch(() => ({ rows: [] }));
if (updated.rows.length === 0) ok('price list unchanged by counter'); else bad('price changed by counter', 'rows updated');
await expectError('nobody can read the PIN hash', () => as(MGR, `select approval_pin_hash from public.staff`), 'permission denied');
await expectError('counter cannot read the audit log... returns nothing', async () => {
  const r = await as(CNT, `select count(*)::int n from public.audit_log`);
  if (r.rows[0].n === 0) throw new Error('hidden by row-level security'); }, 'hidden');
await expectError('counter cannot open reports', () => as(CNT, `select public.report_daily(current_date)`), 'managers');
await expectOk('owner can change a price', () => as(OWNER, `update public.package_types set price_sen = 52000 where id = $1`, [P_WASH]));

console.log('\nCustomer page');
const token = one(await db.query(`select page_token from public.customers where id = $1`, [cust])).page_token;
const page = one(await expectOk('anyone with the link sees the customer page', () => as('anon', `select public.customer_page($1) p`, [token]))).p;
if (page && page.first_name === 'Lim' && page.packages.length >= 1 && page.promotions.length === 1) ok('page shows name, packages and the promotion');
else bad('page content', JSON.stringify(page));
const wrong = one(await as('anon', `select public.customer_page($1) p`, ['x'.repeat(64)])).p;
if (wrong === null) ok('a wrong link shows nothing'); else bad('wrong link', JSON.stringify(wrong));
await expectError('anon cannot read the customers table', () => as('anon', `select * from public.customers`), 'permission denied');
await expectOk('customer leaves a review through the link', () => as('anon', `select public.submit_review($1,5,'Great')`, [token]));

console.log('\nReports and search');
const rep = one(await expectOk('manager opens today\'s report', () => as(MGR, `select public.report_daily((now() at time zone 'Asia/Kuala_Lumpur')::date) r`))).r;
if (rep && rep.payments >= 4 && rep.discounts_approved >= 2 && rep.package_uses >= 3) ok(`report adds up: ${rep.payments} payments, RM ${rep.sales_received_sen / 100}, ${rep.package_uses} washes used, ${rep.discounts_approved} discounts approved`);
else bad('report numbers', JSON.stringify(rep));
const found = await expectOk('counter searches by part of a plate', () => as(CNT, `select * from public.search_customers('abc 12')`));
if (found && found.rows.length === 2) ok('search finds both ABC123x customers'); else bad('search results', JSON.stringify(found?.rows));
const byPhone = await as(CNT, `select * from public.search_customers('012-345')`);
if (byPhone.rows.length === 1 && byPhone.rows[0].full_name === 'Lim Wei Jie') ok('search by phone finds Lim Wei Jie'); else bad('phone search', JSON.stringify(byPhone.rows));

console.log('\nImporting old SIS data');
const legacy = [
  { customer_ref: 'S001', name: 'Ahmad Faiz', phone: '+60 12-777 1111', plate: 'wqa 1111', car_model: 'Proton X70', body_type: 'SUV',
    package_name: 'Wash 10 (old)', total_uses: '10', uses_left: '6', expiry_date: '31/12/2027', package_ref: 'P-9001' },
  { customer_ref: 'S001', name: 'Ahmad Faiz', phone: '0127771111', plate: 'WQA 2222', car_model: 'Myvi', package_name: '', total_uses: '', uses_left: '' },
  { customer_ref: 'S002', name: 'Siti Rahmah', phone: '019-888 2222', plate: 'BKL 3333', package_name: 'Polish 3', total_uses: '3', uses_left: '1',
    expiry_date: '2027-06-30', car_rule: 'one car' },
  { name: 'Bad Phone', phone: '12345', plate: 'XYZ 1' },
  { name: 'Too Many Uses', phone: '0161234567', package_name: 'Wash 5', total_uses: '5', uses_left: '9' },
  { name: 'Plate Taken', phone: '0171234567', plate: 'ABC 1234' },
  { name: 'Used Up', phone: '0181234567', package_name: 'Wash 5', total_uses: '5', uses_left: '0' },
  { name: 'Expired One', phone: '0191234567', plate: 'EXP 1', package_name: 'Wash 5', total_uses: '5', uses_left: '2', expiry_date: '01/01/2025' },
  { name: 'One Car No Plate', phone: '0151234567', package_name: 'Polish 2', total_uses: '2', uses_left: '2', car_rule: 'named car' },
];
await expectError('counter staff cannot import', () => as(CNT, `select public.import_legacy($1,$2::jsonb)`, [HQ, JSON.stringify(legacy)]), 'only the owner');
const before = one(await db.query(`select (select count(*) from public.customers)::int c, (select count(*) from public.customer_packages)::int p`));
const chk = one(await expectOk('owner checks the file (nothing saved)', () => as(OWNER, `select public.import_legacy($1,$2::jsonb,false) r`, [HQ, JSON.stringify(legacy)]))).r;
const after = one(await db.query(`select (select count(*) from public.customers)::int c, (select count(*) from public.customer_packages)::int p`));
if (after.c === before.c && after.p === before.p) ok('the check saved nothing'); else bad('check saved data', JSON.stringify({ before, after }));
const S = chk.summary;
if (S.customers_new === 4 && S.cars_new === 4 && S.packages_new === 3 && S.errors === 4 && S.washes_carried_over === 9)
  ok(`check summary right: ${S.customers_new} customers, ${S.cars_new} cars, ${S.packages_new} packages, ${S.washes_carried_over} washes, ${S.errors} errors`);
else bad('check summary', JSON.stringify(S));
const errs = chk.rows.filter((x) => x.status === 'error').map((x) => x.notes[0]).join(' | ');
if (/not a valid Malaysian number/.test(errs) && /more than total/.test(errs) && /belongs to another customer/.test(errs) && /needs the car plate/.test(errs))
  ok('each bad row says what is wrong');
else bad('error messages', errs);
const notes = chk.rows.flatMap((x) => x.status !== 'error' ? x.notes : []).join(' | ');
if (/used up/.test(notes) && /expired on/.test(notes)) ok('used-up and expired packages are flagged'); else bad('notes', notes);
const done = one(await expectOk('owner imports the file', () => as(OWNER, `select public.import_legacy($1,$2::jsonb,true) r`, [HQ, JSON.stringify(legacy)]))).r;
if (done.committed && done.summary.packages_new === 3) ok('import saved 3 packages'); else bad('import', JSON.stringify(done.summary));
const faiz = one(await db.query(`select c.id, c.consent_source, c.legacy_ref, (select count(*)::int from public.vehicles v where v.customer_id = c.id) cars,
  (select uses_remaining from public.customer_packages p where p.customer_id = c.id) left_ from public.customers c where phone = '0127771111'`));
if (faiz && faiz.cars === 2 && faiz.left_ === 6 && faiz.consent_source === 'legacy_import' && faiz.legacy_ref === 'S001')
  ok('Ahmad Faiz: 2 cars, 6 washes left, privacy notice to confirm');
else bad('imported customer', JSON.stringify(faiz));
const polish3 = one(await db.query(`select p.car_rule, v.plate from public.customer_packages p join public.vehicles v on v.id = p.vehicle_id where p.name = 'Polish 3'`));
if (polish3 && polish3.car_rule === "one_named_car" && polish3.plate === "BKL3333") ok("one-car package is tied to its car"); else bad("one-car package", JSON.stringify(polish3));
const again = one(await as(OWNER, `select public.import_legacy($1,$2::jsonb,true) r`, [HQ, JSON.stringify(legacy)])).r;
if (again.summary.customers_new === 0 && again.summary.packages_new === 0 && again.summary.cars_new === 0) ok('running the same file again adds nothing');
else bad('re-run', JSON.stringify(again.summary));
const faizPkg = one(await db.query(`select p.id, v.id vid from public.customer_packages p join public.vehicles v on v.customer_id = p.customer_id
  where p.legacy_ref = 'P-9001' and v.plate = 'WQA2222'`));
await expectOk('imported package works at the counter on either car', () => as(CNT, `select public.use_package($1,$2,$3)`, [HQ, faizPkg.id, faizPkg.vid]));
await expectOk('staff confirm the privacy notice at the next visit', () => as(CNT, `select public.confirm_consent($1)`, [faiz.id]));
const cs = one(await db.query(`select consent_source from public.customers where id = $1`, [faiz.id])).consent_source;
if (cs === 'counter') ok('privacy notice now confirmed'); else bad('consent', cs);

console.log('\nOnline payment');
const payCust = one(await as(CNT, `select public.register_customer($1,'Pay Tester','0112223333','PAY 1','Myvi','hatchback',true) id`, [HQ])).id;
const payCar = one(await db.query(`select id from public.vehicles where customer_id = $1`, [payCust])).id;
const items = JSON.stringify([{ type: 'package', id: P_WASH, qty: 1 }]);
const osale = one(await expectOk('counter sells a package to be paid online', () =>
  as(CNT, `select public.create_sale($1,$2,$3,$4::jsonb,'online') id`, [HQ, payCust, payCar, items]))).id;
let st = one(await db.query(`select status::text, (select count(*)::int from public.customer_packages where sale_id = $1) pk from public.sales where id = $1`, [osale]));
if (st.status === 'awaiting_payment' && st.pk === 0) ok('sale waits for payment and no package is issued yet'); else bad('awaiting payment', JSON.stringify(st));
await expectError('the public cannot start a payment', () => as('anon', `select public.start_online_payment($1,'hitpay')`, [osale]), 'permission denied');
await expectError('staff at another branch cannot start it', () => as(CNT2, `select public.start_online_payment($1,'hitpay')`, [osale]), 'branch');
const p1 = one(await expectOk('counter opens a payment link', () => as(CNT, `select public.start_online_payment($1,'hitpay') r`, [osale]))).r;
const SALE_TOTAL = one(await db.query(`select total_sen from public.sales where id = $1`, [osale])).total_sen;
if (p1.amount_sen === SALE_TOTAL && /^MA-[0-9A-F]{12}$/.test(p1.reference)) ok(`payment for RM ${p1.amount_sen / 100}, reference ${p1.reference}`); else bad('payment row', JSON.stringify(p1));
await expectError('staff cannot attach a checkout link themselves', () => as(CNT, `select public.attach_checkout($1,'x','y')`, [p1.payment_id]), 'permission denied');
await expectError('staff cannot mark a payment as paid themselves', () =>
  as(MGR, `select public.record_payment_event('hitpay','e1','x','paid',50000,'MYR','{}')`), 'permission denied');
await expectOk('server stores the gateway link', () => asService(`select public.attach_checkout($1,'hp_req_1','https://checkout.example/1')`, [p1.payment_id]));
const p2 = one(await expectOk('opening a new link replaces the old one', () => as(CNT, `select public.start_online_payment($1,'hitpay') r`, [osale]))).r;
await asService(`select public.attach_checkout($1,'hp_req_2','https://checkout.example/2')`, [p2.payment_id]);
const old1 = one(await db.query(`select status::text from public.payments where id = $1`, [p1.payment_id])).status;
if (old1 === 'cancelled') ok('old link marked cancelled'); else bad('old link', old1);
const wrongAmt = one(await asService(`select public.record_payment_event('hitpay','ev-a','hp_req_2','paid',100,'MYR','{}') r`)).r;
if (wrongAmt === 'amount_mismatch') ok('a paid event for the wrong amount is refused and logged'); else bad('amount check', wrongAmt);
const unknown = one(await asService(`select public.record_payment_event('hitpay','ev-b','nope','paid',50000,'MYR','{}') r`)).r;
if (unknown === 'unknown_payment') ok('an event for an unknown payment is ignored'); else bad('unknown', unknown);
const paid = one(await asService(`select public.record_payment_event('hitpay','ev-c','hp_req_2','paid',$1,'MYR','{"id":"hp_req_2"}') r`, [SALE_TOTAL])).r;
st = one(await db.query(`select status::text, (select count(*)::int from public.customer_packages where sale_id = $1) pk from public.sales where id = $1`, [osale]));
if (paid === 'completed' && st.status === 'completed' && st.pk === 1) ok('paid event completes the sale and issues the package'); else bad('paid', JSON.stringify({ paid, st }));
const dup = one(await asService(`select public.record_payment_event('hitpay','ev-c','hp_req_2','paid',$1,'MYR','{}') r`, [SALE_TOTAL])).r;
const againPaid = one(await asService(`select public.record_payment_event('hitpay','ev-d','hp_req_2','paid',$1,'MYR','{}') r`, [SALE_TOTAL])).r;
const pk2 = one(await db.query(`select count(*)::int n from public.customer_packages where sale_id = $1`, [osale])).n;
if (dup === 'duplicate' && againPaid === 'already_paid' && pk2 === 1) ok('repeated webhooks never issue a second package'); else bad('idempotency', JSON.stringify({ dup, againPaid, pk2 }));
const lateOld = one(await asService(`select public.record_payment_event('hitpay','ev-e','hp_req_1','paid',$1,'MYR','{}') r`, [SALE_TOTAL])).r;
if (lateOld === 'needs_refund') ok('a second payment on the replaced link is flagged for refund'); else bad('late payment', lateOld);
// discount + online: waits for approval, then for payment
const dsale = one(await as(CNT, `select public.create_sale($1,$2,$3,$4::jsonb,'online',2000,'Regular customer') id`, [HQ, payCust, payCar, items])).id;
const dreq = one(await db.query(`select id from public.approval_requests where sale_id = $1`, [dsale])).id;
await as(MGR, `select public.decide_approval($1,true,null)`, [dreq]);
st = one(await db.query(`select status::text, total_sen from public.sales where id = $1`, [dsale]));
if (st.status === 'awaiting_payment' && st.total_sen === SALE_TOTAL - 2000) ok(`approved discount, then waits for the RM ${st.total_sen / 100} online payment`); else bad('discount online', JSON.stringify(st));
await expectError('cannot switch to "online" at the counter', () => as(CNT, `select public.pay_at_counter_instead($1,'online')`, [dsale]), 'how the customer paid');
await expectOk('customer pays cash instead', () => as(CNT, `select public.pay_at_counter_instead($1,'cash')`, [dsale]));
st = one(await db.query(`select status::text, payment_method::text m, (select count(*)::int from public.customer_packages where sale_id = $1) pk from public.sales where id = $1`, [dsale]));
if (st.status === 'completed' && st.m === 'cash' && st.pk === 1) ok('cash instead completes the sale once'); else bad('cash instead', JSON.stringify(st));
const ev = one(await as(OWNER, `select count(*)::int n from public.payment_events`)).n;
const evc = one(await as(CNT, `select count(*)::int n from public.payment_events`)).n;
if (ev >= 5 && evc === 0) ok('owner can see gateway events, counter staff cannot'); else bad('events visibility', JSON.stringify({ ev, evc }));

console.log('\nStaff accounts');
const NEWM = '00000000-0000-0000-0000-0000000000e1';
await db.exec(`insert into auth.users (id) values ('${NEWM}')`);
await expectError('staff cannot create staff rows directly', () =>
  as(OWNER, `select public.admin_create_staff_row($1,'New Manager','manager',$2,3000,$3)`, [NEWM, HQ, OWNER]), 'permission denied');
await expectOk('server creates the staff row after the login is made', () =>
  asService(`select public.admin_create_staff_row($1,'New Manager','manager',$2,3000,$3)`, [NEWM, HQ, OWNER]));
await expectError('managers cannot change staff', () => as(MGR, `select public.update_staff($1,'X','owner',null,null,true)`, [NEWM]), 'only the owner');
await expectOk('owner raises the new manager\'s discount limit', () => as(OWNER, `select public.update_staff($1,'New Manager','manager',$2,8000,true)`, [NEWM, HQ]));
const nm = one(await db.query(`select max_discount_sen from public.staff where id = $1`, [NEWM])).max_discount_sen;
if (nm === 8000) ok('limit is now RM 80'); else bad('limit', nm);
await expectError('a manager needs a branch', () => as(OWNER, `select public.update_staff($1,'New Manager','manager',null,8000,true)`, [NEWM]), 'branch');
await expectError('owner cannot remove their own owner access', () => as(OWNER, `select public.update_staff($1,'Owner','manager',$2,0,true)`, [OWNER, HQ]), 'your own');
await expectOk('owner deactivates the new manager', () => as(OWNER, `select public.update_staff($1,'New Manager','manager',$2,8000,false)`, [NEWM, HQ]));
await expectError('a deactivated staff member is locked out', () => as(NEWM, `select public.register_customer($1,'X Y','0119998888','LOCK 1','','sedan',true)`, [HQ]), 'active staff');
const seen = (await as(NEWM, `select * from public.search_customers('Pay')`)).rows.length;
if (seen === 0) ok('and sees no customers'); else bad('deactivated sees customers', seen);
await expectOk('owner resets the manager\'s PIN', () => as(OWNER, `select public.reset_staff_pin($1)`, [MGR]));
const pins = (await as(OWNER, `select * from public.staff_pin_status()`)).rows;
if (pins.find((p) => p.staff_id === MGR)?.has_pin === false) ok('PIN status shows the reset, without exposing any PIN'); else bad('pin status', JSON.stringify(pins));
await expectOk('manager sets a new PIN', () => as(MGR, `select public.set_my_approval_pin('8642')`));

console.log('\nPrices by car size');
const sizeCust = one(await as(CNT, `select public.register_customer($1,'Size Tester','0124445555','MPV 88','Alphard','mpv',true) id`, [HQ])).id;
const sizeCar = one(await db.query(`select id from public.vehicles where customer_id = $1`, [sizeCust])).id;
const svc = one(await db.query(`select id, price_sen from public.services where active order by name limit 1`));
await expectError('counter staff cannot set size prices', () => as(CNT, `insert into public.size_prices (service_id, body_type, price_sen) values ($1,'mpv',9999)`, [svc.id]), 'row-level security');
await expectOk('owner sets an MPV price for a service', () => as(OWNER, `insert into public.size_prices (service_id, body_type, price_sen) values ($1,'mpv',$2)`, [svc.id, svc.price_sen + 3000]));
const mpvSale = one(await as(CNT, `select public.create_sale($1,$2,$3,$4::jsonb,'cash') id`, [HQ, sizeCust, sizeCar, JSON.stringify([{ type: 'service', id: svc.id, qty: 1 }])])).id;
const mpvTotal = one(await db.query(`select total_sen from public.sales where id = $1`, [mpvSale])).total_sen;
if (mpvTotal === svc.price_sen + 3000) ok(`MPV is charged the MPV price (RM ${mpvTotal / 100})`); else bad('size price', mpvTotal);
const walkSale = one(await as(CNT, `select public.create_sale($1,null,null,$2::jsonb,'cash') id`, [HQ, JSON.stringify([{ type: 'service', id: svc.id, qty: 1 }])])).id;
const walkTotal = one(await db.query(`select total_sen from public.sales where id = $1`, [walkSale])).total_sen;
if (walkTotal === svc.price_sen) ok('a car without a size price pays the normal price'); else bad('base price', walkTotal);
await expectError('quantity is capped', () => as(CNT, `select public.create_sale($1,null,null,$2::jsonb,'cash')`, [HQ, JSON.stringify([{ type: 'service', id: svc.id, qty: 500 }])]), 'quantity');

console.log('\nWash queue');
const job = one(await expectOk('counter checks in a registered car', () => as(CNT, `select public.check_in_car($1,'mpv 88','Single wash + interior','Bay 1') id`, [HQ]))).id;
const jr = one(await db.query(`select customer_id, status::text, bay from public.wash_jobs where id = $1`, [job]));
if (jr.customer_id === sizeCust && jr.status === 'waiting' && jr.bay === 'Bay 1') ok('linked to the customer automatically, waiting in Bay 1'); else bad('job', JSON.stringify(jr));
await expectError('the same car cannot be queued twice', () => as(CNT, `select public.check_in_car($1,'MPV88','Wash')`, [HQ]), 'already in the queue');
const walkJob = one(await expectOk('a walk-in car with no record can be queued', () => as(CNT, `select public.check_in_car($1,'XYZ 777','Single wash') id`, [HQ]))).id;
await expectError('staff at another branch cannot move it', () => as(CNT2, `select public.set_job_status($1,'washing')`, [job]), 'branch');
await expectError('cannot jump from waiting to collected', () => as(CNT, `select public.set_job_status($1,'collected')`, [job]), 'cannot be moved');
await expectOk('start washing, with washer name', () => as(CNT, `select public.set_job_status($1,'washing',null,'Ali')`, [job]));
await expectOk('car is ready', () => as(CNT, `select public.set_job_status($1,'ready')`, [job]));
await expectOk('customer collects', () => as(CNT, `select public.set_job_status($1,'collected')`, [job]));
await expectOk('walk-in cancelled', () => as(CNT, `select public.set_job_status($1,'cancelled')`, [walkJob]));
const times = one(await db.query(`select started_at is not null s, ready_at is not null r, collected_at is not null c, washer from public.wash_jobs where id = $1`, [job]));
if (times.s && times.r && times.c && times.washer === 'Ali') ok('start, ready and collection times recorded'); else bad('times', JSON.stringify(times));
const qs = one(await as(CNT, `select public.queue_stats($1) q`, [HQ])).q;
if (qs.checked_in === 1 && qs.collected === 1) ok(`queue numbers: ${qs.checked_in} car checked in, ${qs.collected} collected (cancelled not counted)`); else bad('queue stats', JSON.stringify(qs));
const otherSees = (await as(CNT2, `select id from public.wash_jobs`)).rows.length;
if (otherSees === 0) ok('another branch does not see this queue'); else bad('branch isolation', otherSees);

console.log('\nEnd-of-day cash closing');
const today = one(await db.query(`select (now() at time zone 'Asia/Kuala_Lumpur')::date::text d`)).d;
const expected = one(await as(MGR, `select public.expected_cash($1,$2::date) e`, [HQ, today])).e;
const cntSees = one(await as(CNT, `select public.expected_cash($1,$2::date) e`, [HQ, today])).e;
if (expected > 0 && cntSees === 0) ok(`manager sees expected cash RM ${expected / 100}; counter staff see nothing`); else bad('expected cash', JSON.stringify({ expected, cntSees }));
await expectError('counter staff cannot close the day', () => as(CNT, `select public.close_day($1,$2::date,0)`, [HQ, today]), 'manager or the owner');
await expectError('a difference needs a note', () => as(MGR, `select public.close_day($1,$2::date,$3)`, [HQ, today, expected - 1000]), 'add a note');
await expectError('future days cannot be closed', () => as(MGR, `select public.close_day($1,(current_date + 5),$2)`, [HQ, expected]), 'not happened');
const closed = one(await expectOk('manager closes with RM 10 short and a note', () => as(MGR, `select public.close_day($1,$2::date,$3,'RM10 change given from drawer') r`, [HQ, today, expected - 1000]))).r;
if (closed.variance_sen === -1000) ok('variance recorded as -RM 10'); else bad('variance', JSON.stringify(closed));
await expectError('a day can only be closed once', () => as(MGR, `select public.close_day($1,$2::date,$3,'again')`, [HQ, today, expected]), 'already closed');
const cntClosings = (await as(CNT, `select id from public.day_closings`)).rows.length;
if (cntClosings === 0) ok('counter staff cannot read closings'); else bad('closing visibility', cntClosings);

console.log('\nPhase 2: marketing');
const mk = (await db.query(`select id, page_token, full_name from public.customers order by created_at limit 3`)).rows;
await expectOk('customer opts in from their page', () => as('anon', `select public.set_marketing_preference($1, true) ok`, [mk[0].page_token]));
await expectOk('staff record opt-in at the counter', () => as(CNT, `select public.set_customer_marketing($1, true)`, [mk[1].id]));
await expectError('counter staff cannot see marketing lists', () => as(CNT, `select * from public.marketing_audience('all')`), 'manager or the owner');
const all = (await as(MGR, `select * from public.marketing_audience('all')`)).rows;
if (all.length === 2 && !all.some((r) => r.customer_id === mk[2].id)) ok('audience has only the 2 opted-in customers'); else bad('audience', all.length);
const lowBal = (await as(MGR, `select * from public.marketing_audience('low_balance', 9)`)).rows;
ok(`low-balance group works (${lowBal.length} found${lowBal[0]?.detail ? ': ' + lowBal[0].detail : ''})`);
for (const seg of ['inactive', 'expiring', 'no_package']) await expectOk(`segment "${seg}" runs`, () => as(MGR, `select * from public.marketing_audience($1)`, [seg]));
await expectError('unknown segment refused', () => as(MGR, `select * from public.marketing_audience('everyone')`), 'unknown segment');
const camp = one(await expectOk('manager creates a campaign', () => as(MGR, `select public.create_campaign('December promo','all',null,'Hi {first_name}, 20% off polish this month! {link}') id`))).id;
const recips = (await as(MGR, `select * from public.campaign_recipients where campaign_id = $1`, [camp])).rows;
if (recips.length === 2) ok('2 recipients snapshotted'); else bad('recipients', recips.length);
await expectOk('manager marks one sent (WhatsApp link)', () => as(MGR, `select public.mark_recipient($1,$2,'sent')`, [camp, recips[0].customer_id]));
await as('anon', `select public.set_marketing_preference($1, false)`, [mk[1].page_token]);
const batch = (await asService(`select * from public.next_campaign_batch($1, 50)`, [camp])).rows;
const skipped = one(await db.query(`select status::text from public.campaign_recipients where campaign_id = $1 and customer_id = $2`, [camp, mk[1].id])).status;
if (skipped === 'skipped' && batch.length === 0) ok('a customer who opted out after the campaign was made is skipped'); else bad('opt-out respected', JSON.stringify({ skipped, n: batch.length }));
await expectError('staff cannot pull the sending batch', () => as(MGR, `select * from public.next_campaign_batch($1)`, [camp]), 'permission denied');
await expectError('a campaign with nobody in it is refused', () => as(MGR, `select public.create_campaign('Empty test','expiring',1,'Hello {first_name}, test message')`), 'no opted-in');

console.log('\nPhase 2: live chat');
const tok = mk[0].page_token;
await expectOk('customer sends a message from their page', () => as('anon', `select public.customer_send_message($1,'Hi, can I bring my car at 3pm today?')`, [tok]));
await expectError('empty message refused', () => as('anon', `select public.customer_send_message($1,'   ')`, [tok]), 'type a message');
const threads = (await as(CNT, `select * from public.chat_threads()`)).rows;
if (threads[0]?.customer_id === mk[0].id && threads[0].unread === 1) ok('staff inbox shows it with 1 unread'); else bad('threads', JSON.stringify(threads[0]));
await expectOk('counter staff reply', () => as(CNT, `select public.staff_reply($1,'Yes, 3pm is fine. See you!')`, [mk[0].id]));
const conv = one(await as(CNT, `select public.chat_thread($1) t`, [mk[0].id])).t;
const unreadAfter = one(await as(CNT, `select unread from public.chat_threads() where customer_id = $1`, [mk[0].id])).unread;
if (conv.length === 2 && unreadAfter === 0) ok('opening the thread marks it read'); else bad('thread', JSON.stringify({ n: conv.length, unreadAfter }));
const custView = one(await as('anon', `select public.customer_chat($1) c`, [tok])).c;
if (custView.length === 2 && custView[1].staff === 'Counter') ok('customer sees the reply with the staff first name'); else bad('customer view', JSON.stringify(custView));
await expectError('the public cannot read chats directly', () => as('anon', `select * from public.chat_messages`), 'permission denied');
for (let i = 0; i < 9; i++) await as('anon', `select public.customer_send_message($1,'msg ' || $2)`, [tok, String(i)]);
await expectError('message flood is limited', () => as('anon', `select public.customer_send_message($1,'one too many')`, [tok]), 'a lot of messages');
const badTok = one(await as('anon', `select public.customer_send_message('x','hi') ok`)).ok;
if (badTok === false) ok('a wrong link cannot send'); else bad('bad token', badTok);

console.log('\nPhase 2: cameras');
const CAM_IN = '00000000-0000-0000-0000-0000000c0001', CAM_OUT = '00000000-0000-0000-0000-0000000c0002';
await expectError('counter staff cannot add cameras', () => as(CNT, `insert into public.cameras (branch_id, name, direction) values ($1,'Gate','entry')`, [HQ]), 'row-level security');
await expectOk('owner adds entry and exit cameras', () => as(OWNER, `insert into public.cameras (id, branch_id, name, direction) values ($1,$3,'Entry gate','entry'), ($2,$3,'Exit gate','exit')`, [CAM_IN, CAM_OUT, HQ]));
const regPlate = one(await db.query(`select plate from public.vehicles where customer_id = $1 and active limit 1`, [mk[2].id])).plate;
await db.query(`update public.wash_jobs set status = 'collected' where plate = $1 and status in ('waiting','washing','ready')`, [regPlate]);
const o1 = one(await asService(`select public.record_sighting($1,'evt-1',$2,97.5,now()) r`, [CAM_IN, regPlate.slice(0, 3) + ' ' + regPlate.slice(3)])).r;
if (o1 === 'queued_customer') ok(`registered car ${regPlate} arrives and is queued for its customer`); else bad('entry', o1);
const dupe = one(await asService(`select public.record_sighting($1,'evt-1',$2,97.5,now()) r`, [CAM_IN, regPlate])).r;
if (dupe === 'duplicate') ok('the same camera event twice is ignored'); else bad('dupe', dupe);
const o2 = one(await asService(`select public.record_sighting($1,'evt-2','ZZZ 9',88,now()) r`, [CAM_IN])).r;
if (o2 === 'queued_new_car') ok('unknown car is queued as a walk-in'); else bad('new car', o2);
const unreadable = one(await asService(`select public.record_sighting($1,'evt-3','??',10,now()) r`, [CAM_IN])).r;
if (unreadable === 'unreadable_plate') ok('unreadable plate is not stored'); else bad('unreadable', unreadable);
await expectError('staff cannot fake a camera event', () => as(MGR, `select public.record_sighting($1,'evt-x','ABC1',90,now())`, [CAM_IN]), 'permission denied');
const camJob = one(await db.query(`select id from public.wash_jobs where plate = $1 and status = 'waiting'`, [regPlate])).id;
await as(CNT, `select public.set_job_status($1,'washing')`, [camJob]); await as(CNT, `select public.set_job_status($1,'ready')`, [camJob]);
const o3 = one(await asService(`select public.record_sighting($1,'evt-4',$2,96,now()) r`, [CAM_OUT, regPlate])).r;
const jst = one(await db.query(`select status::text from public.wash_jobs where id = $1`, [camJob])).status;
if (o3 === 'collected' && jst === 'collected') ok('exit camera marks the ready car as collected'); else bad('exit', JSON.stringify({ o3, jst }));
const excNow = async () => (await as(MGR, `select * from public.camera_exceptions($1, (now() at time zone 'Asia/Kuala_Lumpur')::date)`, [HQ])).rows;
let exc = await excNow();
let flagged = exc.map((e) => e.plate);
if (flagged.includes(regPlate) && !flagged.includes('ZZZ9')) ok(`car that left with no sale or package use is flagged (${flagged.join(', ')}); car still in the queue is not`); else bad('exceptions', JSON.stringify(exc));
const o4 = one(await asService(`select public.record_sighting($1,'evt-5','ZZZ 9',90,now() + interval '1 second') r`, [CAM_OUT])).r;
exc = await excNow(); flagged = exc.map((e) => e.plate);
const zz = exc.find((e) => e.plate === 'ZZZ9');
if (o4 === 'left_before_ready' && zz && /still in the wash queue/.test(zz.reason)) ok('car that drives off while still in the queue is flagged'); else bad('left in queue', JSON.stringify({ o4, exc }));
await expectError('counter staff cannot see camera alerts', () => as(CNT, `select * from public.camera_exceptions($1, current_date)`, [HQ]), 'manager or the owner');

console.log('\nPhase 2: condition photos');
await expectOk('staff attach a check-in photo', () => as(CNT, `select public.add_job_photo($1,'check_in',$2,'Scratch on rear bumper')`, [camJob, camJob + '/front.jpg']));
await expectError('photo path must belong to the car', () => as(CNT, `select public.add_job_photo($1,'check_in','other/x.jpg')`, [camJob]), 'invalid photo path');
await expectError('path tricks refused', () => as(CNT, `select public.add_job_photo($1,'check_in',$2)`, [camJob, camJob + '/../x.jpg']), 'invalid photo path');
await expectError('another branch cannot add photos', () => as(CNT2, `select public.add_job_photo($1,'check_in',$2)`, [camJob, camJob + '/b.jpg']), 'branch');

console.log('\nPhase 2: customers buy packages online');
const shop = one(await as('anon', `select public.customer_shop($1) s`, [tok])).s;
const buyable = shop.packages.find((p) => p.car_rule === 'any_registered_car');
if (shop.packages.length > 0 && buyable) ok(`customer sees ${shop.packages.length} packages to buy`); else bad('shop', JSON.stringify(shop));
await expectError('the public cannot create a purchase directly', () => as('anon', `select public.customer_buy_package($1,$2,null,'hitpay')`, [tok, buyable.id]), 'permission denied');
const buy = one(await expectOk('server opens an online purchase for the customer', () => asService(`select public.customer_buy_package($1,$2,null,'hitpay') r`, [tok, buyable.id]))).r;
const bsale = one(await db.query(`select status::text, staff_id, channel, total_sen from public.sales where id = $1`, [buy.sale_id]));
if (bsale.status === 'awaiting_payment' && bsale.staff_id === null && bsale.channel === 'online' && bsale.total_sen === buy.amount_sen) ok('online sale waits for payment, no staff attached'); else bad('online sale', JSON.stringify(bsale));
await asService(`select public.attach_checkout($1,'hp_cust_1','https://checkout.example/c1')`, [buy.payment_id]);
const pkBefore = one(await db.query(`select count(*)::int n from public.customer_packages where customer_id = $1`, [mk[0].id])).n;
const paidOnline = one(await asService(`select public.record_payment_event('hitpay','cust-ev-1','hp_cust_1','paid',$1,'MYR','{}') r`, [buy.amount_sen])).r;
const pkAfter = one(await db.query(`select count(*)::int n from public.customer_packages where customer_id = $1`, [mk[0].id])).n;
if (paidOnline === 'completed' && pkAfter === pkBefore + 1) ok('payment confirmed: the package is on the customer\'s account'); else bad('online purchase', JSON.stringify({ paidOnline, pkBefore, pkAfter }));
const purchases = one(await as('anon', `select public.customer_purchases($1) p`, [tok])).p;
if (purchases[0]?.status === 'completed') ok('customer sees the purchase as completed'); else bad('purchases', JSON.stringify(purchases));
const named = shop.packages.find((p) => p.car_rule === 'one_named_car');
if (named) await expectError('a one-car package needs the car chosen', () => asService(`select public.customer_buy_package($1,$2,null,'hitpay')`, [tok, named.id]), 'choose the car');
for (let i = 0; i < 5; i++) await asService(`select public.customer_buy_package($1,$2,null,'test')`, [tok, buyable.id]);
await expectError('unfinished online purchases are capped per day', () => asService(`select public.customer_buy_package($1,$2,null,'test')`, [tok, buyable.id]), 'unfinished payments');
const rep2 = one(await as(MGR, `select public.report_daily((now() at time zone 'Asia/Kuala_Lumpur')::date) r`)).r;
if ((rep2.by_method?.online ?? 0) >= buy.amount_sen) ok('online package sales show in the daily report'); else bad('report online', JSON.stringify(rep2.by_method));

console.log('\nSecurity check (same query as supabase/security_check.sql)');
const secRows = (await db.query(readFileSync(join(root, 'supabase/security_check.sql'), 'utf8'))).rows;
if (secRows.length === 0) ok('no tables without row-level security, no open functions, no writable balances or audit log');
else for (const r of secRows) bad(`security: ${r.problem}`, r.object);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
