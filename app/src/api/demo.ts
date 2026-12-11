// Demo mode: runs the real Phase 1 database (same SQL files as production)
// inside the browser with PGlite, so the prototype follows the real rules.
// Nothing is saved: reloading the page starts fresh.
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import stubs from '../../../db/tests/supabase_stubs.sql?raw'
import schema from '../../../db/supabase/migrations/20261116000001_schema.sql?raw'
import functions from '../../../db/supabase/migrations/20261116000002_functions.sql?raw'
import security from '../../../db/supabase/migrations/20261116000003_security.sql?raw'
import importSql from '../../../db/supabase/migrations/20261125000001_import.sql?raw'
import paymentsSql from '../../../db/supabase/migrations/20261126000001_payments_and_staff.sql?raw'
import operationsSql from '../../../db/supabase/migrations/20261207000001_operations.sql?raw'
import phase2Sql from '../../../db/supabase/migrations/20261211000001_phase2.sql?raw'
import type { Api, Me, SaleInput } from './types'

const HQ = '00000000-0000-0000-0000-0000000000b1'
const OWNER = '00000000-0000-0000-0000-00000000000a'
const MGR = '00000000-0000-0000-0000-00000000000b'
const CNT = '00000000-0000-0000-0000-00000000000c'
const P10 = '00000000-0000-0000-0000-00000000a001'
const P5 = '00000000-0000-0000-0000-00000000a002'
const PPOL = '00000000-0000-0000-0000-00000000a003'
const SWASH = '00000000-0000-0000-0000-00000000a101'
const SPOL = '00000000-0000-0000-0000-00000000a102'
const SINT = '00000000-0000-0000-0000-00000000a103'

const KL_DAY = (day: string) => `((($1)::date)::timestamp at time zone 'Asia/Kuala_Lumpur')`.replace('$1', `'${day}'`)

// Demo keeps photos in memory only (the live system uses private Supabase Storage).
const DEMO_PHOTOS = new Map<string, string>()
export async function shrinkImage(file: File, max: number): Promise<string> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = url })
    const k = Math.min(1, max / Math.max(img.width, img.height))
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k)
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
    return c.toDataURL('image/jpeg', 0.8)
  } finally { URL.revokeObjectURL(url) }
}

export function createDemoApi(): Api {
  const db = new PGlite({ extensions: { pgcrypto } })
  let uid = CNT
  let readyPromise: Promise<void> | null = null

  async function asUser<T = any>(user: string | 'anon', sql: string, params: unknown[] = []): Promise<T[]> {
    const r = await db.transaction(async (tx) => {
      if (user === 'anon') await tx.exec('set local role anon')
      else {
        await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user])
        await tx.exec('set local role authenticated')
      }
      return tx.query(sql, params)
    })
    return r.rows as T[]
  }
  const q = <T = any>(sql: string, params: unknown[] = []) => asUser<T>(uid, sql, params)
  const one = async <T = any>(sql: string, params: unknown[] = []) => (await q<T>(sql, params))[0]
  const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : (d as string | null))

  async function branchId(): Promise<string> {
    const me = await one<{ branch_id: string | null }>('select branch_id from public.staff where id = auth.uid()')
    return me?.branch_id ?? HQ
  }

  async function seed() {
    await db.exec(stubs)
    await db.exec(schema)
    await db.exec(functions)
    await db.exec(security)
    await db.exec(importSql)
    await db.exec(paymentsSql)
    await db.exec(operationsSql)
    await db.exec(phase2Sql)
    await db.exec(`
      insert into auth.users (id) values ('${OWNER}'), ('${MGR}'), ('${CNT}');
      insert into public.branches (id, code, name, is_hq) values ('${HQ}', 'HQ', 'HQ', true);
      insert into public.staff (id, full_name, role, branch_id, max_discount_sen) values
        ('${OWNER}', 'Owner', 'owner', null, null),
        ('${MGR}', 'Manager', 'manager', '${HQ}', 5000),
        ('${CNT}', 'Counter staff', 'counter', '${HQ}', null);
      update public.staff set approval_pin_hash = extensions.crypt('2468', extensions.gen_salt('bf', 4)) where id = '${MGR}';
      update public.staff set approval_pin_hash = extensions.crypt('1357', extensions.gen_salt('bf', 4)) where id = '${OWNER}';
      insert into public.package_types (id, name, uses_total, price_sen, validity_days, car_rule) values
        ('${P10}', 'Wash package · 10 washes', 10, 65000, 365, 'any_registered_car'),
        ('${P5}', 'Wash package · 5 washes', 5, 35000, 180, 'any_registered_car'),
        ('${PPOL}', 'Polish package · 2 sessions', 2, 52000, 365, 'one_named_car');
      insert into public.services (id, name, price_sen) values
        ('${SWASH}', 'Single wash', 8000), ('${SPOL}', 'Polish', 28000), ('${SINT}', 'Interior cleaning', 12000);
      insert into public.promotions (title, details, starts_on, ends_on) values
        ('Sample promotion', 'Shown on every customer page. The owner sets real promotions.', current_date, current_date + 30);
    `)
    // Sample customers, created through the same functions the counter uses.
    const reg = async (name: string, phone: string, plate: string, car: string, body: string) =>
      (await asUser<{ id: string }>(CNT, `select public.register_customer($1,$2,$3,$4,$5,$6::public.body_type,true) id`, [HQ, name, phone, plate, car, body]))[0].id
    const car = async (cust: string) => (await asUser<{ id: string }>(CNT, 'select id from public.vehicles where customer_id = $1 order by created_at', [cust]))[0].id
    const sell = async (cust: string, vehicle: string, pkg: string, method = 'cash') =>
      (await asUser<{ id: string }>(CNT, `select public.create_sale($1,$2,$3,$4::jsonb,$5::public.payment_method) id`, [HQ, cust, vehicle, JSON.stringify([{ type: 'package', id: pkg, qty: 1 }]), method]))[0].id
    const pkgOf = async (sale: string) => (await asUser<{ id: string }>(CNT, 'select id from public.customer_packages where sale_id = $1', [sale]))[0].id
    const use = (pkg: string, vehicle: string) => asUser(CNT, 'select public.use_package($1,$2,$3)', [HQ, pkg, vehicle])

    const lim = await reg('Lim Wei Jie', '012-345 6789', 'ABC 1234', 'Honda City', 'sedan')
    const limCar = await car(lim)
    await asUser(MGR, `select public.add_vehicle($1,$2,'VDE 5678','Toyota Vellfire','mpv')`, [HQ, lim])
    const limWash = await pkgOf(await sell(lim, limCar, P10))
    for (let i = 0; i < 3; i++) await use(limWash, limCar)
    const limPol = await pkgOf(await sell(lim, limCar, PPOL, 'card'))
    await use(limPol, limCar)
    const nur = await reg('Nur Aisyah', '019-876 5432', 'ABC 1239', 'Perodua Myvi', 'hatchback')
    const nurCar = await car(nur)
    const nurWash = await pkgOf(await sell(nur, nurCar, P5, 'duitnow'))
    await use(nurWash, nurCar)
    await reg('Tan Mei Ling', '016-234 5678', 'WXY 8899', 'Proton X50', 'suv')
    const raj = await reg('Raj Kumar', '017-555 1212', 'VHF 2210', 'Toyota Hilux', 'other')
    const rajCar = await car(raj)
    await asUser(CNT, `select public.create_sale($1,$2,$3,$4::jsonb,'cash',4000,'Regular customer asked for a discount')`, [HQ, raj, rajCar, JSON.stringify([{ type: 'package', id: P5, qty: 1 }])])
    await asUser(CNT, `select public.create_sale($1,null,null,$2::jsonb,'duitnow')`, [HQ, JSON.stringify([{ type: 'service', id: SWASH, qty: 1 }])])
    // two sample reviews, left through customers' own pages
    const tokens = (await db.query<{ page_token: string }>(`select page_token from public.customers order by created_at limit 2`)).rows
    if (tokens[0]) await asUser('anon', 'select public.submit_review($1, 5, $2)', [tokens[0].page_token, 'Very thorough, car looks new. Staff were friendly.'])
    if (tokens[1]) await asUser('anon', 'select public.submit_review($1, 4, $2)', [tokens[1].page_token, 'Good wash, a bit of a wait on Saturday.'])
    // bigger cars cost more for single services, and a few cars in today's queue
    await asUser(OWNER, `insert into public.size_prices (service_id, body_type, price_sen) values
      ('${SWASH}', 'suv', 10000), ('${SWASH}', 'mpv', 12000), ('${SINT}', 'suv', 15000), ('${SINT}', 'mpv', 18000)`)
    const j1 = (await asUser(CNT, `select public.check_in_car($1, 'VDE 5678', 'Wash from package', 'Bay 1') id`, [HQ]))[0].id
    await asUser(CNT, `select public.set_job_status($1, 'washing', null, 'Ali')`, [j1])
    const j2 = (await asUser(CNT, `select public.check_in_car($1, 'WXY 8899', 'Single wash + interior', 'Bay 2') id`, [HQ]))[0].id
    await asUser(CNT, `select public.set_job_status($1, 'washing', null, 'Kumar')`, [j2])
    await asUser(CNT, `select public.set_job_status($1, 'ready')`, [j2])
    await asUser(CNT, `select public.check_in_car($1, 'BKR 2024', 'Single wash', null, 'Walk-in, waiting at the cafe')`, [HQ])
    // Phase 2 samples: customers who agreed to offers, a customer message, and two cameras with today's plate reads
    for (const t of tokens) await asUser('anon', 'select public.set_marketing_preference($1, true)', [t.page_token])
    await asUser(CNT, 'select public.set_customer_marketing($1, true)', [raj])
    if (tokens[0]) await asUser('anon', 'select public.customer_send_message($1, $2)', [tokens[0].page_token, 'Hi, can I bring the Vellfire in on Saturday at 10am?'])
    await asUser(OWNER, `insert into public.cameras (branch_id, name, direction, auto_queue) values ($1, 'Entry gate', 'entry', false), ($1, 'Exit gate', 'exit', false)`, [HQ])
    const cams = (await db.query<{ id: string; direction: string }>('select id, direction from public.cameras order by direction')).rows
    const entryCam = cams.find((c) => c.direction === 'entry')!.id, exitCam = cams.find((c) => c.direction === 'exit')!.id
    const seen = (cam: string, plate: string, minsAgo: number) => db.query(`select public.record_sighting($1, $2, $3, 94, now() - make_interval(mins => $4))`, [cam, `seed-${plate}-${minsAgo}`, plate, minsAgo])
    await seen(entryCam, 'VDE 5678', 95); await seen(entryCam, 'WXY 8899', 70); await seen(entryCam, 'BKR 2024', 25)
    await seen(entryCam, 'PKR 7781', 140); await seen(exitCam, 'PKR 7781', 85)
  }

  const api: Api = {
    mode: 'demo',
    demoUsers: [
      { id: CNT, label: 'Counter staff' },
      { id: MGR, label: 'Manager (PIN 2468)' },
      { id: OWNER, label: 'Owner (PIN 1357)' },
    ],
    ready() { return (readyPromise ??= seed()) },
    async switchUser(id) { uid = id },
    async me() {
      const r = await one<Me>(`select s.id, s.full_name, s.role, s.branch_id, coalesce(b.name, 'All branches') as branch_name
        from public.staff s left join public.branches b on b.id = s.branch_id where s.id = auth.uid()`)
      return r ?? null
    },
    searchCustomers: (term) => q('select * from public.search_customers($1)', [term]),
    async customer(id) {
      const c = await one(`select id, full_name, phone, created_at, page_token, consent_source, marketing_opt_in from public.customers where id = $1`, [id])
      if (!c) throw new Error('Customer not found')
      const vehicles = await q(`select id, plate, brand_model, body_type, active from public.vehicles where customer_id = $1 order by created_at`, [id])
      const packages = (await q(`select id, name, car_rule, vehicle_id, uses_total, uses_remaining, expires_at
        from public.customer_packages where customer_id = $1 order by (uses_remaining > 0) desc, created_at desc`, [id]))
        .map((p) => ({ ...p, expires_at: iso(p.expires_at) }))
      const history = (await q(`
        select * from (
          select u.used_at as at, 'Used: ' || cp.name as what, v.plate, s.full_name as staff, u.balance_after || ' left' as detail
          from public.package_usages u
          join public.customer_packages cp on cp.id = u.customer_package_id
          join public.vehicles v on v.id = u.vehicle_id
          left join public.staff s on s.id = u.staff_id
          where cp.customer_id = $1
          union all
          select sa.completed_at, 'Bought: ' || string_agg(si.description, ', '), v.plate, st.full_name,
                 'RM ' || to_char(sa.total_sen / 100.0, 'FM999,990.00') || ' · ' || sa.payment_method
          from public.sales sa
          join public.sale_items si on si.sale_id = sa.id
          left join public.vehicles v on v.id = sa.vehicle_id
          left join public.staff st on st.id = sa.staff_id
          where sa.customer_id = $1 and sa.status = 'completed'
          group by sa.id, v.plate, st.full_name
        ) h order by at desc limit 15`, [id])).map((h) => ({ ...h, at: iso(h.at) }))
      return { ...c, created_at: iso(c.created_at), vehicles, packages, history }
    },
    async registerCustomer(i) {
      return (await one(`select public.register_customer($1,$2,$3,$4,$5,$6::public.body_type,$7) id`,
        [await branchId(), i.full_name, i.phone, i.plate, i.brand_model, i.body_type, i.consent])).id
    },
    async addVehicle(customerId, plate, brandModel, bodyType, reason) {
      return (await one(`select public.add_vehicle($1,$2,$3,$4,$5::public.body_type,$6) id`, [await branchId(), customerId, plate, brandModel, bodyType, reason])).id
    },
    async usePackage(pkgId, vehicleId) {
      return (await one(`select public.use_package($1,$2,$3) b`, [await branchId(), pkgId, vehicleId])).b
    },
    async requestCarChange(pkgId, vehicleId, reason) {
      return (await one(`select public.request_car_change($1,$2,$3,$4) id`, [await branchId(), pkgId, vehicleId, reason])).id
    },
    async priceList() {
      return {
        packages: await q(`select * from public.package_types where active order by price_sen desc`),
        services: await q(`select * from public.services where active order by name`),
        size_prices: await q(`select id, package_type_id, service_id, body_type, price_sen from public.size_prices`),
      }
    },
    async createSale(i: SaleInput) {
      return (await one(`select public.create_sale($1,$2,$3,$4::jsonb,$5::public.payment_method,$6,$7) id`,
        [await branchId(), i.customer_id, i.vehicle_id, JSON.stringify(i.items), i.payment_method, i.discount_sen, i.reason])).id
    },
    async sale(id) {
      const s = await one(`select s.id, s.status, s.subtotal_sen, s.discount_sen, s.total_sen, s.payment_method, s.completed_at, c.full_name as customer_name, c.phone as customer_phone,
          v.plate, st.full_name as staff
        from public.sales s left join public.customers c on c.id = s.customer_id left join public.vehicles v on v.id = s.vehicle_id
        left join public.staff st on st.id = s.staff_id where s.id = $1`, [id])
      const items = await q(`select description, quantity, list_price_sen from public.sale_items where sale_id = $1 order by description`, [id])
      const r = await one(`select id, status, decision_note from public.approval_requests where sale_id = $1 order by requested_at desc limit 1`, [id])
      const p = await one(`select id, status, checkout_url, provider from public.payments where sale_id = $1 order by created_at desc limit 1`, [id])
      return { ...s, completed_at: iso(s.completed_at), items, request: r ?? null, payment: p ?? null }
    },
    async sellAtListPrice(saleId) { await q('select public.sell_at_list_price($1)', [saleId]) },
    approvers: () => q(`select id, full_name, role from public.staff where role in ('owner','manager') and active order by role desc`),
    async approveWithPin(reqId, managerId, pin, approve) {
      return (await one(`select public.approve_with_pin($1,$2,$3,$4) r`, [reqId, managerId, pin, approve])).r
    },
    async approvals(onlyPending) {
      return (await q(`
        select r.id, r.kind, r.status, r.amount_sen, r.reason, r.requested_at,
               rq.full_name as requested_by, dc.full_name as decided_by, c.full_name as customer, v.plate,
               case r.kind
                 when 'discount' then (select string_agg(description, ', ') from public.sale_items where sale_id = r.sale_id)
                 when 'car_change' then (select name from public.customer_packages where id = r.customer_package_id)
                 else 'Add car to customer' end as item
        from public.approval_requests r
        left join public.sales sa on sa.id = r.sale_id
        left join public.customer_packages cp on cp.id = r.customer_package_id
        left join public.vehicles v on v.id = coalesce(r.vehicle_id, sa.vehicle_id)
        left join public.customers c on c.id = coalesce(sa.customer_id, cp.customer_id, v.customer_id)
        left join public.staff rq on rq.id = r.requested_by
        left join public.staff dc on dc.id = r.decided_by
        where (not $1 or r.status = 'pending')
        order by r.requested_at desc limit 50`, [onlyPending])).map((a) => ({ ...a, requested_at: iso(a.requested_at) }))
    },
    async decideApproval(reqId, approve, note) { await q('select public.decide_approval($1,$2,$3)', [reqId, approve, note]) },
    async reportDaily(day) { return (await one(`select public.report_daily($1::date) r`, [day])).r },
    async salesOn(day) {
      const from = KL_DAY(day)
      return (await q(`
        select sa.id, sa.completed_at as at, c.full_name as customer, v.plate,
               string_agg(si.description || case when si.quantity > 1 then ' ×' || si.quantity else '' end, ', ') as items,
               sa.payment_method, sa.total_sen, sa.discount_sen, st.full_name as staff
        from public.sales sa
        join public.sale_items si on si.sale_id = sa.id
        left join public.customers c on c.id = sa.customer_id
        left join public.vehicles v on v.id = sa.vehicle_id
        left join public.staff st on st.id = sa.staff_id
        where sa.status = 'completed' and sa.completed_at >= ${from} and sa.completed_at < ${from} + interval '1 day'
        group by sa.id, c.full_name, v.plate, st.full_name
        order by sa.completed_at desc`)).map((s) => ({ ...s, at: iso(s.at) }))
    },
    packageTypes: () => q('select * from public.package_types order by active desc, price_sen desc'),
    async updatePackageType(id, patch) {
      const sets = Object.keys(patch).map((k, i) => `${k} = $${i + 2}`).join(', ')
      await q(`update public.package_types set ${sets} where id = $1`, [id, ...Object.values(patch)])
    },
    services: () => q('select * from public.services order by active desc, name'),
    async updateService(id, patch) {
      const sets = Object.keys(patch).map((k, i) => `${k} = $${i + 2}`).join(', ')
      await q(`update public.services set ${sets} where id = $1`, [id, ...Object.values(patch)])
    },
    staffList: () => q(`select s.id, s.full_name, s.role, b.name as branch, s.branch_id, s.max_discount_sen, s.active, coalesce(p.has_pin, false) as has_pin
      from public.staff s left join public.branches b on b.id = s.branch_id
      left join public.staff_pin_status() p on p.staff_id = s.id
      order by s.active desc, case s.role when 'owner' then 0 when 'manager' then 1 else 2 end, s.full_name`),
    async customerPage(token) { return (await asUser('anon', 'select public.customer_page($1) p', [token]))[0].p },
    async submitReview(token, rating, comment) {
      return (await asUser('anon', 'select public.submit_review($1,$2,$3) ok', [token, rating, comment]))[0].ok
    },
    async importLegacy(rows, commit) {
      return (await one('select public.import_legacy($1, $2::jsonb, $3) r', [await branchId(), JSON.stringify(rows), commit])).r
    },
    async confirmConsent(customerId) { await q('select public.confirm_consent($1)', [customerId]) },
    async reissuePageToken(customerId) { return (await one('select public.reissue_page_token($1) t', [customerId])).t },
    // Demo: the 'test' provider stands in for the gateway; no money moves.
    async startOnlinePayment(saleId) {
      const r = (await one(`select public.start_online_payment($1, 'test') r`, [saleId])).r
      const url = `demo-payment:${r.reference}`
      await db.query('select public.attach_checkout($1, $2, $3)', [r.payment_id, `test_${r.reference}`, url])
      return { url, payment_id: r.payment_id }
    },
    async payAtCounterInstead(saleId, method) { await q('select public.pay_at_counter_instead($1, $2::public.payment_method)', [saleId, method]) },
    async simulatePayment(saleId) {
      const p = (await db.query<any>(`select id, provider_ref, amount_sen from public.payments where sale_id = $1 and status = 'pending' order by created_at desc limit 1`, [saleId])).rows[0]
      if (!p) throw new Error('No open payment link for this sale')
      return (await db.query<any>(`select public.record_payment_event('test', $1, $2, 'paid', $3, 'MYR', '{"demo":true}') r`, [`demo:${p.id}`, p.provider_ref, p.amount_sen])).rows[0].r
    },
    async createPackageType(p) {
      await q(`insert into public.package_types (name, uses_total, price_sen, validity_days, car_rule) values ($1, $2, $3, $4, $5::public.car_rule)`,
        [p.name, p.uses_total, p.price_sen, p.validity_days, p.car_rule])
    },
    async createService(sv) { await q(`insert into public.services (name, price_sen) values ($1, $2)`, [sv.name, sv.price_sen]) },
    promotions: () => q(`select id, title, details, starts_on::text, ends_on::text, active from public.promotions order by active desc, ends_on desc`),
    async createPromotion(p) { await q(`insert into public.promotions (title, details, starts_on, ends_on) values ($1, $2, $3, $4)`, [p.title, p.details, p.starts_on, p.ends_on]) },
    async updatePromotion(id, patch) {
      const keys = Object.keys(patch).filter((k) => ['title', 'details', 'starts_on', 'ends_on', 'active'].includes(k))
      if (!keys.length) return
      await q(`update public.promotions set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [id, ...keys.map((k) => (patch as any)[k])])
    },
    async reviews() {
      const rows = await q(`select r.id, r.created_at, r.rating, r.comment, split_part(c.full_name, ' ', 1) as customer
        from public.reviews r left join public.customers c on c.id = r.customer_id order by r.created_at desc limit 50`)
      return rows.map((r: any) => ({ ...r, created_at: iso(r.created_at) }))
    },
    async exportData() {
      return [
        { name: 'customers', rows: await q(`select full_name, phone, created_at, consent_source, legacy_ref from public.customers order by full_name`) },
        { name: 'cars', rows: await q(`select v.plate, v.brand_model, v.body_type, v.active, c.full_name as customer, c.phone from public.vehicles v join public.customers c on c.id = v.customer_id order by v.plate`) },
        { name: 'packages', rows: await q(`select c.full_name as customer, c.phone, p.name as package, p.uses_total, p.uses_remaining, p.expires_at, v.plate as named_car
            from public.customer_packages p join public.customers c on c.id = p.customer_id left join public.vehicles v on v.id = p.vehicle_id order by c.full_name`) },
      ]
    },
    branches: () => q(`select id, name from public.branches order by is_hq desc, name`),
    async inviteStaff(i) {
      await q('select public.assert_owner()')
      const id = (await db.query<any>('select gen_random_uuid() id')).rows[0].id
      await db.query('insert into auth.users (id) values ($1)', [id])
      await db.query('select public.admin_create_staff_row($1, $2, $3::public.staff_role, $4, $5, $6)', [id, i.full_name, i.role, i.branch_id, i.max_discount_sen, uid])
    },
    async updateStaff(id, i) {
      await q('select public.update_staff($1, $2, $3::public.staff_role, $4, $5, $6)', [id, i.full_name, i.role, i.branch_id, i.max_discount_sen, i.active])
      return null
    },
    async resetStaffPin(id) { await q('select public.reset_staff_pin($1)', [id]) },
    async setMyPin(pin) { await q('select public.set_my_approval_pin($1)', [pin]) },
    async setSizePrice(kind, id, body, price_sen) {
      const col = kind === 'package' ? 'package_type_id' : 'service_id'
      if (price_sen == null) await q(`delete from public.size_prices where ${col} = $1 and body_type = $2`, [id, body])
      else await q(`insert into public.size_prices (${col}, body_type, price_sen) values ($1, $2, $3)
        on conflict (${col}, body_type) do update set price_sen = excluded.price_sen`, [id, body, price_sen])
    },
    async jobs() {
      const rows = await q(`select j.id, j.plate, j.services, j.status, j.bay, j.washer, j.notes, j.created_at, j.started_at, j.ready_at, j.collected_at,
          c.full_name as customer, c.phone, c.page_token
        from public.wash_jobs j left join public.customers c on c.id = j.customer_id
        where j.status in ('waiting','washing','ready') or (j.created_at at time zone 'Asia/Kuala_Lumpur')::date = (now() at time zone 'Asia/Kuala_Lumpur')::date
        order by j.created_at`)
      return rows.map((r: any) => ({ ...r, created_at: iso(r.created_at), started_at: iso(r.started_at), ready_at: iso(r.ready_at), collected_at: iso(r.collected_at) }))
    },
    async queueStats() { return (await one('select public.queue_stats($1) q', [await branchId()])).q },
    async checkIn(i) { return (await one('select public.check_in_car($1, $2, $3, $4, $5, $6) id', [await branchId(), i.plate, i.services, i.bay ?? null, i.notes ?? null, i.sale_id ?? null])).id },
    async setJobStatus(id, status, washer) { await q('select public.set_job_status($1, $2::public.job_status, null, $3)', [id, status, washer ?? null]) },
    async dayClosing(day) {
      const b = await branchId()
      const expected = (await one('select public.expected_cash($1, $2::date) e', [b, day])).e
      const c = await one(`select d.counted_cash_sen, d.variance_sen, d.note, s.full_name as closed_by, d.closed_at from public.day_closings d
        left join public.staff s on s.id = d.closed_by where d.branch_id = $1 and d.business_day = $2::date`, [b, day])
      return { expected_cash_sen: expected, closing: c ? { ...c, closed_at: iso(c.closed_at) } : null }
    },
    async closeDay(day, counted_sen, note) { await q('select public.close_day($1, $2::date, $3, $4)', [await branchId(), day, counted_sen, note || null]) },

    // ---- Phase 2: customer page (as the public, through the personal link)
    customerShop: async (token) => (await asUser('anon', 'select public.customer_shop($1) s', [token]))[0].s,
    async customerBuyPackage(token, packageTypeId, vehicleId) {
      // demo: the database step the customer-checkout server function performs, with the test gateway
      const r = (await db.query<any>(`select public.customer_buy_package($1, $2, $3, 'test') r`, [token, packageTypeId, vehicleId])).rows[0].r
      await db.query('select public.attach_checkout($1, $2, $3)', [r.payment_id, `test_${r.reference}`, `demo-payment:${r.reference}`])
      return { url: `demo-payment:${r.reference}`, sale_id: r.sale_id }
    },
    async simulateCustomerPayment(saleId) {
      const p = (await db.query<any>(`select id, provider_ref, amount_sen from public.payments where sale_id = $1 and status = 'pending' order by created_at desc limit 1`, [saleId])).rows[0]
      if (!p) throw new Error('No open payment for this purchase')
      return (await db.query<any>(`select public.record_payment_event('test', $1, $2, 'paid', $3, 'MYR', '{"demo":true}') r`, [`demo:${p.id}`, p.provider_ref, p.amount_sen])).rows[0].r
    },
    async customerPurchases(token) {
      const p = (await asUser('anon', 'select public.customer_purchases($1) p', [token]))[0].p ?? []
      return p.map((x: any) => ({ ...x, at: iso(x.at) }))
    },
    async setMarketingPreference(token, optIn) { await asUser('anon', 'select public.set_marketing_preference($1, $2)', [token, optIn]) },
    async customerChat(token) { return (await asUser('anon', 'select public.customer_chat($1) c', [token]))[0].c ?? [] },
    async customerSendMessage(token, body) { await asUser('anon', 'select public.customer_send_message($1, $2)', [token, body]) },

    // ---- Phase 2: staff
    async setCustomerMarketing(customerId, optIn) { await q('select public.set_customer_marketing($1, $2)', [customerId, optIn]) },
    async chatThreads() { return (await q('select * from public.chat_threads()')).map((t: any) => ({ ...t, last_at: iso(t.last_at) })) },
    async chatThread(customerId) { return (await one('select public.chat_thread($1) t', [customerId])).t },
    async staffReply(customerId, body) { await q('select public.staff_reply($1, $2)', [customerId, body]) },
    marketingAudience: (segment, days) => q('select * from public.marketing_audience($1, $2)', [segment, days]),
    async createCampaign(name, segment, days, message) { return (await one('select public.create_campaign($1, $2, $3, $4) id', [name, segment, days, message])).id },
    async campaigns() {
      const rows = await q(`select k.id, k.name, k.segment, k.message, k.created_at,
          count(r.*)::int as total, count(*) filter (where r.status = 'sent')::int as sent, count(*) filter (where r.status = 'skipped')::int as skipped,
          count(*) filter (where r.status = 'failed')::int as failed, count(*) filter (where r.status = 'pending')::int as pending
        from public.campaigns k left join public.campaign_recipients r on r.campaign_id = k.id group by k.id order by k.created_at desc`)
      return rows.map((r: any) => ({ ...r, created_at: iso(r.created_at) }))
    },
    campaignRecipients: (id) => q(`select r.customer_id, c.full_name, r.phone, c.page_token, r.status, r.error
      from public.campaign_recipients r join public.customers c on c.id = r.customer_id where r.campaign_id = $1 order by c.full_name`, [id]),
    async markRecipient(campaignId, customerId, status) { await q('select public.mark_recipient($1, $2, $3::public.recipient_status)', [campaignId, customerId, status]) },
    async sendCampaignApi(campaignId) {
      // demo: the whatsapp-send server function in test mode (nothing is really sent)
      await q('select public.assert_manager()')
      const batch = (await db.query<any>('select * from public.next_campaign_batch($1, 50)', [campaignId])).rows
      for (const r of batch) await db.query('select public.record_campaign_result($1, $2, true, null)', [campaignId, r.customer_id])
      return { sent: batch.length, failed: 0, more: batch.length === 50 }
    },
    cameras: () => q('select id, name, direction, auto_queue, active from public.cameras order by direction, name'),
    async addCamera(c) { await q('insert into public.cameras (branch_id, name, direction, auto_queue) values ($1, $2, $3, $4)', [await branchId(), c.name, c.direction, c.auto_queue]) },
    async updateCamera(id, patch) {
      const keys = Object.keys(patch).filter((k) => ['name', 'direction', 'auto_queue', 'active'].includes(k))
      if (keys.length) await q(`update public.cameras set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [id, ...keys.map((k) => (patch as any)[k])])
    },
    async sightings(day) {
      const rows = await q(`select v.id, c.name as camera, v.direction, v.plate, v.confidence::float as confidence, v.seen_at, cu.full_name as customer, v.outcome
        from public.vehicle_sightings v join public.cameras c on c.id = v.camera_id left join public.customers cu on cu.id = v.customer_id
        where (v.seen_at at time zone 'Asia/Kuala_Lumpur')::date = $1::date order by v.seen_at desc limit 200`, [day])
      return rows.map((r: any) => ({ ...r, seen_at: iso(r.seen_at) }))
    },
    async cameraExceptions(day) {
      return (await q('select * from public.camera_exceptions($1, $2::date)', [await branchId(), day])).map((r: any) => ({ ...r, first_seen: iso(r.first_seen), last_seen: iso(r.last_seen) }))
    },
    async simulateSighting(cameraId, plate) {
      return (await db.query<any>('select public.record_sighting($1, $2, $3, 95, now()) r', [cameraId, `demo-${Date.now()}`, plate])).rows[0].r
    },
    async jobPhotos(jobId) {
      const rows = await q('select id, stage, storage_path, note, taken_at from public.job_photos where job_id = $1 order by taken_at', [jobId])
      return rows.map((r: any) => ({ id: r.id, stage: r.stage, note: r.note, taken_at: iso(r.taken_at) ?? '', url: DEMO_PHOTOS.get(r.storage_path) ?? '' }))
    },
    async addJobPhoto(jobId, stage, file, note) {
      const path = `${jobId}/${crypto.randomUUID()}.jpg`
      DEMO_PHOTOS.set(path, await shrinkImage(file, 900))
      await q('select public.add_job_photo($1, $2, $3, $4)', [jobId, stage, path, note || null])
    },
  }
  return api
}
