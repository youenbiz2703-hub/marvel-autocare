// Tests the server functions (payment-create, payment-webhook, staff-admin)
// against PostgREST + the real migrations, with HitPay replaced by a fake.
import { createHmac, randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { hitpayProvider, hmacSha256Hex, toSen } from '../../supabase/functions/_shared/payments'
import { makeCreatePaymentHandler, makeWebhookHandler, makeStaffAdminHandler, makeCustomerCheckoutHandler, makeAnprHandler, makeWhatsappSendHandler, callerId, type Rpc } from '../../supabase/functions/_shared/handlers'
import { whatsappCloudSender, toInternational } from '../../supabase/functions/_shared/messaging'
import { parseAnpr } from '../../supabase/functions/_shared/anpr'
import { supabaseKeys } from '../../supabase/functions/_shared/keys'

const URL_ = 'http://127.0.0.1:54321', SECRET = 'test-secret-test-secret-test-secret-123456', SALT = 'webhook-salt-123'
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt = (c: object) => { const h = b64({ alg: 'HS256', typ: 'JWT' }), p = b64({ exp: Math.floor(Date.now() / 1000) + 3600, ...c }); return `${h}.${p}.${createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}` }
const HQ = '00000000-0000-0000-0000-0000000000b1', OWNER = '00000000-0000-0000-0000-00000000000a', MGR = '00000000-0000-0000-0000-00000000000b', CNT = '00000000-0000-0000-0000-00000000000c'
const ANON = jwt({ role: 'anon' }), SERVICE = jwt({ role: 'service_role' })
const tok = (uid: string) => jwt({ role: 'authenticated', sub: uid, aud: 'authenticated' })
const client = (token: string) => createClient(URL_, ANON, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } })
const userRpc = (auth: string): Rpc => { const c = createClient(URL_, ANON, { auth: { persistSession: false }, global: { headers: { Authorization: auth } } }); return (fn, a) => c.rpc(fn, a) as any }
const admin = client(SERVICE)
const adminRpc: Rpc = (fn, a) => admin.rpc(fn, a) as any

let pass = 0, fail = 0
const ok = (n: string) => { pass++; console.log('  pass  ' + n) }
const bad = (n: string, e: unknown) => { fail++; console.log('  FAIL  ' + n + '\n        ' + (e instanceof Error ? e.message : JSON.stringify(e))) }
const check = (n: string, cond: boolean, detail?: unknown) => (cond ? ok(n) : bad(n, detail))

console.log('Gateway adapter (HitPay)')
const node = createHmac('sha256', 'k').update('{"a":1}').digest('hex')
check('HMAC matches Node crypto', (await hmacSha256Hex('k', '{"a":1}')) === node)
check('amounts convert to sen', toSen('65.00') === 6500 && toSen(12.5) === 1250 && toSen('1,050.10') === 105010)
const calls: any[] = []
let nextId = 0
const fakeHitpay: typeof fetch = async (input: any, init: any) => {
  calls.push({ url: String(input), headers: init.headers, body: new URLSearchParams(init.body) })
  nextId++
  return new Response(JSON.stringify({ id: `hp_${nextId}`, url: `https://securecheckout.sandbox.hit-pay.com/payment-request/@marvel/hp_${nextId}/checkout`, status: 'pending' }), { status: 201 })
}
const provider = hitpayProvider({ apiKey: 'sandbox-key', webhookSalt: SALT, sandbox: true, fetch: fakeHitpay })
async function hitpayWebhook(body: object, salt = SALT) {
  const raw = JSON.stringify(body)
  return new Request('http://x/payment-webhook', { method: 'POST', body: raw, headers: { 'content-type': 'application/json', 'Hitpay-Signature': await hmacSha256Hex(salt, raw), 'Hitpay-Event-Type': 'completed', 'Hitpay-Event-Object': 'payment_request' } })
}

console.log('\nSupabase keys in the functions\' environment')
const envOf = (o: Record<string, string>) => (k: string) => o[k]
const kNew = supabaseKeys(envOf({ SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SECRET_KEYS: '{"default":"sb_secret_abc"}', SUPABASE_PUBLISHABLE_KEYS: '{"default":"sb_publishable_xyz"}', SUPABASE_SERVICE_ROLE_KEY: 'legacy.jwt.s', SUPABASE_ANON_KEY: 'legacy.jwt.a' }))
check('new secret and publishable keys are used when the project has them', kNew.secret === 'sb_secret_abc' && kNew.publishable === 'sb_publishable_xyz')
const kOld = supabaseKeys(envOf({ SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'legacy.jwt.s', SUPABASE_ANON_KEY: 'legacy.jwt.a' }))
check('older projects fall back to the service_role and anon keys', kOld.secret === 'legacy.jwt.s' && kOld.publishable === 'legacy.jwt.a')
const kNamed = supabaseKeys(envOf({ SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SECRET_KEYS: '{"marvel":"sb_secret_named"}', SUPABASE_ANON_KEY: 'a' }))
check('a secret key with another name is still found', kNamed.secret === 'sb_secret_named')
let threw = false; try { supabaseKeys(envOf({ SUPABASE_URL: 'https://p.supabase.co' })) } catch { threw = true }
check('a function with no secret key stops with a clear error', threw)

console.log('\nPayment link and confirmation')
const counter = client(tok(CNT))
const { data: prices } = await counter.from('package_types').select('id, price_sen').eq('active', true).order('name')
const pkg = prices!.find((p: any) => p.price_sen > 0)!
const { data: cid } = await counter.rpc('register_customer', { p_branch_id: HQ, p_full_name: 'Online Payer', p_phone: '0135557777', p_plate: 'ONL 1', p_brand_model: 'Axia', p_body_type: 'hatchback', p_consent: true })
const { data: veh } = await counter.from('vehicles').select('id').eq('customer_id', cid).single()
const { data: saleId, error: se } = await counter.rpc('create_sale', { p_branch_id: HQ, p_customer_id: cid, p_vehicle_id: veh!.id, p_items: [{ type: 'package', id: pkg.id, qty: 1 }], p_payment_method: 'online' })
check('counter records an online sale', !se && !!saleId, se)
const create = makeCreatePaymentHandler({ provider, userRpc, adminRpc, siteUrl: 'https://marvel.example', allowOrigin: 'https://marvel.example' })
const pre = await create(new Request('http://x', { method: 'OPTIONS' }))
check('browser pre-check is allowed for the app\'s address only', pre.status === 204 && pre.headers.get('access-control-allow-origin') === 'https://marvel.example')
const noAuth = await create(new Request('http://x', { method: 'POST', body: JSON.stringify({ sale_id: saleId }) }))
check('no login, no payment link', noAuth.status === 401)
const res = await create(new Request('http://x', { method: 'POST', headers: { authorization: `Bearer ${tok(CNT)}` }, body: JSON.stringify({ sale_id: saleId }) }))
const link: any = await res.json()
check('staff get a HitPay checkout link', res.status === 200 && link.url.includes('hit-pay.com'), link)
const sent = calls[0]
check('HitPay is called on the sandbox with the API key, never the browser', sent.url === 'https://api.sandbox.hit-pay.com/v1/payment-requests' && sent.headers['X-BUSINESS-API-KEY'] === 'sandbox-key')
check(`amount sent as ringgit (${sent.body.get('amount')} MYR) with our reference`, sent.body.get('amount') === (pkg.price_sen / 100).toFixed(2) && sent.body.get('currency') === 'MYR' && /^MA-/.test(sent.body.get('reference_number')))
check('customer name and return address passed on', sent.body.get('name') === 'Online Payer' && sent.body.get('redirect_url') === 'https://marvel.example/paid')
const other = await create(new Request('http://x', { method: 'POST', headers: { authorization: `Bearer ${tok(CNT)}` }, body: JSON.stringify({ sale_id: randomUUID() }) }))
check('unknown sale is refused', other.status === 400)

const hook = makeWebhookHandler({ provider, adminRpc })
const completed = { id: 'hp_1', status: 'completed', amount: (pkg.price_sen / 100).toFixed(2), currency: 'MYR', reference_number: sent.body.get('reference_number'), payments: [{ id: 'pay_1', status: 'succeeded', amount: (pkg.price_sen / 100).toFixed(2) }] }
const forged = await hook(await hitpayWebhook(completed, 'wrong-salt'))
check('webhook with a forged signature is rejected (401)', forged.status === 401)
const tampered = await hitpayWebhook(completed)
const tamperedBody = JSON.stringify({ ...completed, amount: '1.00' })
const t2 = await hook(new Request('http://x', { method: 'POST', body: tamperedBody, headers: tampered.headers }))
check('webhook body changed after signing is rejected', t2.status === 401)
let { data: s1 } = await counter.from('sales').select('status').eq('id', saleId).single()
check('sale still waiting before payment', s1!.status === 'awaiting_payment')
const good = await hook(await hitpayWebhook(completed))
const goodBody: any = await good.json()
check('genuine HitPay webhook completes the sale', good.status === 200 && goodBody.outcome === 'completed', goodBody)
;({ data: s1 } = await counter.from('sales').select('status').eq('id', saleId).single())
const { data: issued } = await counter.from('customer_packages').select('id').eq('sale_id', saleId)
check('sale completed and package issued once', s1!.status === 'completed' && issued!.length === 1)
const dup = await (await hook(await hitpayWebhook(completed))).json() as any
check('HitPay retrying the same webhook changes nothing', dup.outcome === 'duplicate')
const ignored = await hook(new Request('http://x', { method: 'POST', body: '{"id":"ch_1"}', headers: { 'Hitpay-Signature': await hmacSha256Hex(SALT, '{"id":"ch_1"}'), 'Hitpay-Event-Object': 'charge' } }))
check('other HitPay event types are accepted and ignored', ignored.status === 200)
const { data: rep } = await client(tok(MGR)).rpc('report_daily', { p_day: new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10) })
check('daily report counts the online payment', (rep.by_method?.online ?? 0) >= pkg.price_sen, rep.by_method)

console.log('\nStaff accounts')
const made: string[] = [], banned: Record<string, boolean> = {}
const authAdmin = {
  async invite(email: string) { if (email === 'taken@x.com') throw new Error('A user with this email address has already been registered'); const id = randomUUID(); await admin.rpc('test_make_auth_user', { p_id: id }); made.push(id); return { id } },
  async remove(id: string) { made.splice(made.indexOf(id), 1) },
  async setBanned(id: string, b: boolean) { banned[id] = b },
}
const staffFn = makeStaffAdminHandler({ userRpc, adminRpc, authAdmin, siteUrl: 'https://marvel.example', allowOrigin: '*' })
const call = (uid: string, body: object) => staffFn(new Request('http://x', { method: 'POST', headers: { authorization: `Bearer ${tok(uid)}` }, body: JSON.stringify(body) }))
check('reads the caller from the token', callerId(`Bearer ${tok(OWNER)}`) === OWNER)
const byMgr = await call(MGR, { action: 'invite', email: 'a@b.com', full_name: 'Amir', role: 'counter', branch_id: HQ })
check('a manager cannot invite staff (403)', byMgr.status === 403)
const inv = await call(OWNER, { action: 'invite', email: 'Amir@Example.com', full_name: 'Amir', role: 'counter', branch_id: HQ })
const invBody: any = await inv.json()
check('owner invites a counter staff member', inv.status === 200 && invBody.invited === 'amir@example.com', invBody)
const { data: list } = await client(tok(OWNER)).from('staff').select('id, full_name, role, active').eq('id', invBody.staff_id)
check('new staff row created with the right role', list?.[0]?.role === 'counter' && list[0].full_name === 'Amir', list)
const badRole = await call(OWNER, { action: 'invite', email: 'b@b.com', full_name: 'B', role: 'boss', branch_id: HQ })
check('unknown role refused', badRole.status === 400)
const noBranch = await call(OWNER, { action: 'invite', email: 'c@c.com', full_name: 'Chong', role: 'manager', branch_id: null })
check('a manager without a branch is refused, and the half-made login removed', noBranch.status === 400 && made.length === 1)
const taken = await call(OWNER, { action: 'invite', email: 'taken@x.com', full_name: 'Dup', role: 'counter', branch_id: HQ })
check('an email already in use is refused', taken.status === 400)
const off = await call(OWNER, { action: 'update', staff_id: invBody.staff_id, full_name: 'Amir', role: 'counter', branch_id: HQ, active: false })
check('owner switches off a staff member\'s access and login', off.status === 200 && banned[invBody.staff_id] === true)
const self = await call(OWNER, { action: 'update', staff_id: OWNER, full_name: 'Dennis', role: 'manager', branch_id: HQ, active: true })
check('owner cannot demote themselves', self.status === 400)

console.log('\nPhase 2: customer buys a package online')
const ownerC = client(tok(OWNER))
const { data: custRow } = await counter.from('customers').select('id, page_token').eq('id', cid).single()
const shopFn = makeCustomerCheckoutHandler({ provider, adminRpc, siteUrl: 'https://marvel.example', allowOrigin: 'https://marvel.example' })
const post = (h: (r: Request) => Promise<Response>, body: object) => h(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }))
check('fake link code refused', (await post(shopFn, { token: 'abc', package_type_id: pkg.id })).status === 400)
const anonShop: any = (await client(ANON).rpc('customer_shop', { p_token: custRow!.page_token })).data
const anyCar = anonShop.packages.find((p: any) => p.car_rule === 'any_registered_car')
const buyRes = await post(shopFn, { token: custRow!.page_token, package_type_id: anyCar.id })
const buyBody: any = await buyRes.json()
check('customer gets a HitPay checkout link from their page', buyRes.status === 200 && buyBody.url.includes('hit-pay.com'), buyBody)
const lastCall = calls[calls.length - 1]
check('charged the package price, named for the package', lastCall.body.get('amount') === (buyBody.amount_sen / 100).toFixed(2) && lastCall.body.get('purpose').includes(anyCar.name))
const paidHook = await hook(await hitpayWebhook({ id: `hp_${nextId}`, status: 'completed', amount: (buyBody.amount_sen / 100).toFixed(2), currency: 'MYR', payments: [{ id: 'pay_cust' }] }))
const paidBody: any = await paidHook.json()
const { data: purchases }: any = await client(ANON).rpc('customer_purchases', { p_token: custRow!.page_token })
check('payment webhook completes the online purchase', paidBody.outcome === 'completed' && purchases[0].status === 'completed', { paidBody, purchases })

console.log('\nPhase 2: number-plate cameras')
const CAM = randomUUID()
const { error: camErr } = await ownerC.from('cameras').insert({ id: CAM, branch_id: HQ, name: 'Entry gate', direction: 'entry' })
check('owner registers an entry camera', !camErr, camErr)
const anpr = makeAnprHandler({ adminRpc, key: 'cam-key-123' })
const camPost = (q: string, body: string, ct = 'application/json') => anpr(new Request(`http://x/anpr-webhook?${q}`, { method: 'POST', body, headers: { 'content-type': ct } }))
check('wrong camera key refused (401)', (await camPost(`camera=${CAM}&key=nope`, '{"plate":"ABC1"}')).status === 401)
check('missing camera id refused (400)', (await camPost(`key=cam-key-123`, '{"plate":"ABC1"}')).status === 400)
const j1: any = await (await camPost(`camera=${CAM}&key=cam-key-123`, JSON.stringify({ plate: 'onl 1', confidence: 96.4, event_id: 'e-100', seen_at: new Date().toISOString() }))).json()
check('JSON plate read for a registered car queues it', j1.outcome === 'queued_customer' || j1.outcome === 'already_in_queue', j1)
const j2: any = await (await camPost(`camera=${CAM}&key=cam-key-123`, JSON.stringify({ plate: 'onl 1', confidence: 96.4, event_id: 'e-100' }))).json()
check('the same camera event twice is ignored', j2.outcome === 'duplicate', j2)
const hik = `--boundary\r\nContent-Type: application/xml\r\n\r\n<?xml version="1.0" encoding="UTF-8"?>\n<EventNotificationAlert version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema"><ipAddress>192.168.1.64</ipAddress><channelID>1</channelID><dateTime>2026-12-11T10:15:00+08:00</dateTime><eventType>ANPR</eventType><ANPR><licensePlate>WQX 5512</licensePlate><confidenceLevel>93</confidenceLevel></ANPR><UUID>evt-hik-1</UUID></EventNotificationAlert>\r\n--boundary\r\nContent-Type: image/jpeg\r\n\r\nÿØÿ\r\n--boundary--`
check('Hikvision-style XML is read', parseAnpr(hik, 'multipart/form-data; boundary=boundary')?.plate === 'WQX 5512')
const j3: any = await (await camPost(`camera=${CAM}&key=cam-key-123`, hik, 'multipart/form-data; boundary=boundary')).json()
check('unknown car from an XML alert is queued as a walk-in', j3.outcome === 'queued_new_car', j3)
const j4: any = await (await camPost(`camera=${CAM}&key=cam-key-123`, '{"note":"heartbeat"}')).json()
check('camera heartbeats without a plate are accepted and ignored', j4.outcome === 'no_plate')

console.log('\nPhase 2: WhatsApp campaign')
await client(ANON).rpc('set_marketing_preference', { p_token: custRow!.page_token, p_opt_in: true })
const mgr = client(tok(MGR))
const { data: campId, error: ce } = await mgr.rpc('create_campaign', { p_name: 'Year-end', p_segment: 'all', p_days: null, p_message: 'Hi {first_name}, year-end promo! {link}' })
check('manager creates a campaign', !ce && !!campId, ce)
const waCalls: any[] = []
let failNext = false
const fakeMeta: typeof fetch = async (u: any, init: any) => { waCalls.push({ url: String(u), headers: init.headers, body: JSON.parse(init.body) }); if (failNext) { failNext = false; return new Response(JSON.stringify({ error: { message: 'Recipient not on WhatsApp' } }), { status: 400 }) } return new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), { status: 200 }) }
const sender = whatsappCloudSender({ token: 'meta-token', phoneNumberId: '1234567890', template: 'marvel_promo', language: 'en', fetch: fakeMeta })
const waFn = makeWhatsappSendHandler({ userRpc, adminRpc, sender, siteUrl: 'https://marvel.example', allowOrigin: '*' })
const waPost = (uid: string) => waFn(new Request('http://x', { method: 'POST', headers: { authorization: `Bearer ${tok(uid)}` }, body: JSON.stringify({ campaign_id: campId }) }))
check('counter staff cannot send campaigns (403)', (await waPost(CNT)).status === 403)
const waRes: any = await (await waPost(MGR)).json()
check(`manager sends: ${waRes.sent} sent, ${waRes.failed} failed`, waRes.sent >= 1 && waRes.failed === 0, waRes)
const w0 = waCalls[0]
check('Meta Cloud API called with an approved template', w0.url === 'https://graph.facebook.com/v21.0/1234567890/messages' && w0.body.type === 'template' && w0.body.template.name === 'marvel_promo' && w0.headers.Authorization === 'Bearer meta-token')
check('phone sent in international format, with first name and personal link', /^60\d{8,10}$/.test(w0.body.to) && w0.body.template.components[0].parameters[1].text.startsWith('https://marvel.example/c/'))
check('phone format helper', toInternational('012-345 6789') === '60123456789')
const again: any = await (await waPost(MGR)).json()
check('sending again does not message anyone twice', again.sent === 0)
const { data: recips }: any = await mgr.from('campaign_recipients').select('status, channel').eq('campaign_id', campId)
check('each recipient recorded as sent through the API', recips.every((r: any) => r.status === 'sent' && r.channel === 'whatsapp_api'), recips)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
