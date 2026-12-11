// Runs the app's live-mode API (src/api/supabase.ts) against PostgREST + the real migrations.
import { createHmac } from 'node:crypto'
import { createSupabaseApi } from '../../../app/src/api/supabase'
import http from 'node:http'
import { hitpayProvider, hmacSha256Hex } from '../../supabase/functions/_shared/payments'
import { makeCustomerCheckoutHandler, makeWebhookHandler, makeWhatsappSendHandler, makeAnprHandler, type Rpc } from '../../supabase/functions/_shared/handlers'
import { whatsappCloudSender } from '../../supabase/functions/_shared/messaging'

const URL_ = 'http://127.0.0.1:54321'
const SECRET = 'test-secret-test-secret-test-secret-123456'
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt = (claims: object) => {
  const head = b64({ alg: 'HS256', typ: 'JWT' }), body = b64({ exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000), ...claims })
  return `${head}.${body}.${createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url')}`
}
const ANON = jwt({ role: 'anon' })
const OWNER = '00000000-0000-0000-0000-00000000000a', MGR = '00000000-0000-0000-0000-00000000000b', CNT = '00000000-0000-0000-0000-00000000000c'
async function as(uid: string) {
  const api = createSupabaseApi(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false } })
  // sign in by handing the client a session for this staff member
  const sb: any = (api as any)
  return { api, token: jwt({ role: 'authenticated', sub: uid, aud: 'authenticated' }) }
}

let pass = 0, fail = 0
const ok = (n: string) => { pass++; console.log('  pass  ' + n) }
const bad = (n: string, e: unknown) => { fail++; console.log('  FAIL  ' + n + '\n        ' + (e instanceof Error ? e.message : JSON.stringify(e))) }
async function t<T>(name: string, fn: () => Promise<T>, check?: (v: T) => boolean): Promise<T | undefined> {
  try { const v = await fn(); if (check && !check(v)) { bad(name, v); return v } ok(name); return v } catch (e) { bad(name, e) }
}
async function expectErr(name: string, fn: () => Promise<unknown>, re: RegExp) {
  try { await fn(); bad(name, 'expected an error') } catch (e: any) { re.test(e.message) ? ok(`${name}  (${e.message})`) : bad(name, e) }
}

const { createClient } = await import('@supabase/supabase-js')
function staffApi(uid: string) {
  const token = jwt({ role: 'authenticated', sub: uid, aud: 'authenticated' })
  return createSupabaseApi(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${token}` } } })
}
const counter = staffApi(CNT), manager = staffApi(MGR), owner = staffApi(OWNER)
const anon = createSupabaseApi(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false } })

console.log('Counter staff')
const cid = await t('register a customer', () => counter.registerCustomer({ full_name: 'Lim Wei Jie', phone: '012-345 6789', plate: 'abc 1234', brand_model: 'Honda City', body_type: 'sedan', consent: true }))
await t('search by plate', () => counter.searchCustomers('ABC12'), (r) => r.length === 1 && r[0].plates[0] === 'ABC1234')
const prices = await t('read the price list', () => counter.priceList(), (p) => p.packages.length === 2 && p.services.length === 1)
let c = await t('open the customer profile', () => counter.customer(cid!), (x) => x.vehicles.length === 1 && x.consent_source === 'counter')
const veh = c!.vehicles[0].id
const sale1 = await t('sell a package at list price', () => counter.createSale({ customer_id: cid!, vehicle_id: veh, items: [{ type: 'package', id: prices!.packages[0].id, qty: 1 }], payment_method: 'duitnow', discount_sen: 0, reason: null }))
await t('sale is completed', () => counter.sale(sale1!), (s) => s.status === 'completed' && s.total_sen === 65000)
c = await counter.customer(cid!)
const pkg = c.packages[0]
await t('use one wash', () => counter.usePackage(pkg.id, veh), (left) => left === 9)
await t('history shows purchase and use', () => counter.customer(cid!), (x) => x.history.length >= 2)
const v2 = await t('add a second car (needs approval: customer has an any-car package)', () => counter.addVehicle(cid!, 'VDE 5678', 'Vellfire', 'mpv', 'Wife\'s car'))
const sale2 = await t('sell with a RM40 discount', () => counter.createSale({ customer_id: cid!, vehicle_id: veh, items: [{ type: 'service', id: prices!.services[0].id, qty: 1 }], payment_method: 'cash', discount_sen: 4000, reason: 'Regular customer' }))
const s2 = await t('sale waits for approval', () => counter.sale(sale2!), (s) => s.status === 'pending_approval' && !!s.request)
await t('list approvers', () => counter.approvers(), (a) => a.some((x) => x.id === MGR))
await t('wrong manager PIN is refused', () => counter.approveWithPin(s2!.request!.id, MGR, '0000', true), (r) => r === 'wrong_pin')
await t('right manager PIN approves', () => counter.approveWithPin(s2!.request!.id, MGR, '2468', true), (r) => r === 'approved')
await t('counter sees own requests', () => counter.approvals(false), (a) => a.length >= 1)
await expectErr('counter cannot open reports', () => counter.reportDaily(new Date().toISOString().slice(0, 10)), /manager/i)
await t('counter cannot change prices (no rows changed)', async () => { await counter.updatePackageType(prices!.packages[0].id, { price_sen: 1 }); return (await owner.packageTypes())[0].price_sen }, (p) => p !== 1)

console.log('\nManager')
await t('pending add-car request shows', () => manager.approvals(true), (a) => a.some((x) => x.kind === 'add_car'))
const addReq = (await manager.approvals(true)).find((x) => x.kind === 'add_car')!
await t('manager approves the second car', () => manager.decideApproval(addReq.id, true, 'OK'))
await t('second car is now active', () => counter.customer(cid!), (x) => x.vehicles.every((v) => v.active))
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
await t('daily report adds up', () => manager.reportDaily(today), (r) => r.payments === 2 && r.sales_received_sen === 65000 + 4000 && r.package_uses === 1 && r.discounts_approved === 1)
await t('sales list for today', () => manager.salesOn(today), (r) => r.length === 2)

console.log('\nOwner')
await t('change a package price', () => owner.updatePackageType(prices!.packages[0].id, { price_sen: 68000 }))
await t('price list shows the new price', () => counter.priceList(), (p) => p.packages.some((x) => x.price_sen === 68000))
await t('change a service price', () => owner.updateService(prices!.services[0].id, { price_sen: 9000 }))
await t('staff list', () => owner.staffList(), (s) => s.length === 3)
const rows = [
  { name: 'Ahmad Faiz', phone: '012-777 1111', plate: 'WQA 1111', package_name: 'Wash 10 (old)', total_uses: '10', uses_left: '6', expiry_date: '31/12/2027' },
  { name: 'Bad Phone', phone: '123' },
]
await t('check an import file (nothing saved)', () => owner.importLegacy(rows, false), (r) => !r.committed && r.summary.customers_new === 1 && r.summary.errors === 1)
await t('import it', () => owner.importLegacy(rows, true), (r) => r.committed && r.summary.packages_new === 1)
await expectErr('counter cannot import', () => counter.importLegacy(rows, true), /owner/i)
const ahmad = (await counter.searchCustomers('Ahmad'))[0]
await t('imported customer flagged for privacy notice', () => counter.customer(ahmad.customer_id), (x) => x.consent_source === 'legacy_import' && x.packages[0].uses_remaining === 6)
await t('counter confirms the privacy notice', () => counter.confirmConsent(ahmad.customer_id))
const oldToken = (await counter.customer(cid!)).page_token
await expectErr('counter cannot make a new customer link', () => counter.reissuePageToken(cid!), /manager or the owner/i)
const newToken = await t('owner makes a new customer link', () => owner.reissuePageToken(cid!), (x) => /^[a-f0-9]{64}$/.test(x))

console.log('\nCustomer page (no login)')
await t('old link no longer works', () => anon.customerPage(oldToken), (p) => p === null)
await t('new link shows packages and promotion', () => anon.customerPage(newToken!), (p) => !!p && p.first_name === 'Lim' && p.packages.length === 1 && p.promotions.length === 1)
await t('customer leaves a review', () => anon.submitReview(newToken!, 5, 'Great'), (x) => x === true)

console.log('\nOperations (size prices, queue, receipt, closing)')
const svc0 = (await owner.services())[0]
await t('owner sets an MPV price', () => owner.setSizePrice('service', svc0.id, 'mpv', svc0.price_sen + 2000))
await t('price list includes size prices', () => counter.priceList(), (p) => p.size_prices.some((x) => x.service_id === svc0.id && x.body_type === 'mpv'))
await t('owner updates the MPV price (upsert)', () => owner.setSizePrice('service', svc0.id, 'mpv', svc0.price_sen + 3000))
const lim = await counter.customer(cid!)
const mpv = lim.vehicles.find((v) => v.body_type === 'mpv')!
const s3 = await t('sell a single wash for the MPV', () => counter.createSale({ customer_id: cid!, vehicle_id: mpv.id, items: [{ type: 'service', id: svc0.id, qty: 1 }], payment_method: 'cash', discount_sen: 0, reason: null }))
await t('receipt data: items, plate, staff', () => counter.sale(s3!), (x) => x.total_sen === svc0.price_sen + 3000 && x.items.length === 1 && x.plate === mpv.plate && !!x.staff)
await t('owner removes the MPV price', () => owner.setSizePrice('service', svc0.id, 'mpv', null))
const jid = await t('check a car into the queue', () => counter.checkIn({ plate: mpv.plate, services: 'Single wash', bay: 'Bay 1', sale_id: s3! }))
await t('queue lists it with the customer', () => counter.jobs(), (j) => j.some((x) => x.id === jid && x.customer === 'Lim Wei Jie' && x.status === 'waiting'))
await t('start, ready, collected', async () => { await counter.setJobStatus(jid!, 'washing', 'Ali'); await counter.setJobStatus(jid!, 'ready'); await counter.setJobStatus(jid!, 'collected'); return (await counter.jobs()).find((x) => x.id === jid)! }, (j) => j.status === 'collected' && j.washer === 'Ali')
await t('queue numbers', () => counter.queueStats(), (q) => q.collected >= 1)
const dc = await t('manager sees expected cash', () => manager.dayClosing(today), (d) => d.expected_cash_sen > 0 && d.closing === null)
await t('manager closes the day exactly', () => manager.closeDay(today, dc!.expected_cash_sen, ''))
await t('closing recorded with who closed it', () => manager.dayClosing(today), (d) => d.closing?.variance_sen === 0 && d.closing?.closed_by === 'Manager')
await expectErr('counter cannot close the day', () => counter.closeDay(today, 0, 'x'), /manager or the owner/i)


// ---------------- Phase 2 ----------------
// The server functions run in this process (same code Supabase runs), reached through the gateway on /functions/v1.
const SERVICE = jwt({ role: 'service_role' })
const svc = createClient(URL_, ANON, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${SERVICE}` } } })
const adminRpc: Rpc = (fn, a) => svc.rpc(fn, a) as any
const userRpc = (auth: string): Rpc => { const c = createClient(URL_, ANON, { auth: { persistSession: false }, global: { headers: { Authorization: auth } } }); return (fn, a) => c.rpc(fn, a) as any }
const SALT = 'live-salt'
let hp = 0
const hitpayCalls: URLSearchParams[] = []
const provider = hitpayProvider({ apiKey: 'sandbox-key', webhookSalt: SALT, sandbox: true, fetch: (async (_u: any, init: any) => { hitpayCalls.push(new URLSearchParams(init.body)); hp++; return new Response(JSON.stringify({ id: `hp_live_${hp}`, url: `https://securecheckout.sandbox.hit-pay.com/payment-request/@marvel/hp_live_${hp}/checkout`, status: 'pending' }), { status: 201 }) }) as any })
const metaCalls: any[] = []
const sender = whatsappCloudSender({ token: 'meta-token', phoneNumberId: '111', template: 'marvel_promo', language: 'en', fetch: (async (_u: any, init: any) => { metaCalls.push(JSON.parse(init.body)); return new Response('{"messages":[{"id":"wamid.x"}]}', { status: 200 }) }) as any })
const fns: Record<string, (r: Request) => Promise<Response>> = {
  'customer-checkout': makeCustomerCheckoutHandler({ provider, adminRpc, siteUrl: 'https://marvel.example', allowOrigin: '*' }),
  'payment-webhook': makeWebhookHandler({ provider, adminRpc }),
  'whatsapp-send': makeWhatsappSendHandler({ userRpc, adminRpc, sender, siteUrl: 'https://marvel.example', allowOrigin: '*' }),
  'anpr-webhook': makeAnprHandler({ adminRpc, key: 'cam-key' }),
}
const host = http.createServer(async (req, res) => {
  const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer)
  const name = (req.url ?? '').split('?')[0].replace(/^\//, '')
  const h = fns[name]
  if (!h) { res.writeHead(404); return res.end('no function') }
  const r = await h(new Request(`http://fn${req.url}`, { method: req.method, headers: req.headers as any, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) }))
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()))
})
await new Promise<void>((r) => host.listen(54322, '127.0.0.1', () => r()))
const gw = (path: string, body: string, headers: Record<string, string> = {}) => fetch(`${URL_}/functions/v1/${path}`, { method: 'POST', body, headers })

console.log('\nPhase 2: customer buys a package on their own page')
const token = (await counter.customer(cid!)).page_token
const shop = await t('customer sees packages on sale with their own price', () => anon.customerShop(token), (x) => !!x && x.packages.length >= 1 && x.cars.some((v) => v.plate === 'ABC1234'))
const anyPkg = shop!.packages.find((p) => p.car_rule === 'any_registered_car') ?? shop!.packages[0]
const before = (await anon.customerPage(token))!.packages.length
const buy = await t('buying opens a HitPay checkout (through the customer-checkout function)', () => anon.customerBuyPackage(token, anyPkg.id, veh), (r) => r.url.includes('hit-pay.com') && !!r.sale_id)
await t('charged the price shown on the page', async () => hitpayCalls[hitpayCalls.length - 1].get('amount'), (a) => a === ((shop!.packages.find((p) => p.id === anyPkg.id)!.prices?.[veh] ?? anyPkg.price_sen) / 100).toFixed(2))
await t('purchase shows as waiting for payment', () => anon.customerPurchases(token), (p) => p[0]?.sale_id === buy!.sale_id && p[0].status === 'awaiting_payment')
await expectErr('a made-up link cannot buy', () => anon.customerBuyPackage('f'.repeat(64), anyPkg.id, veh), /link|not valid|not found/i)
const hookBody = JSON.stringify({ id: `hp_live_${hp}`, status: 'completed', amount: hitpayCalls[hitpayCalls.length - 1].get('amount'), currency: 'MYR', payments: [{ id: 'pay_live' }] })
await t('HitPay confirms payment through the payment-webhook function', async () => (await gw('payment-webhook', hookBody, { 'content-type': 'application/json', 'Hitpay-Signature': await hmacSha256Hex(SALT, hookBody) })).json(), (r: any) => r.outcome === 'completed')
await t('purchase completed', () => anon.customerPurchases(token), (p) => p[0].status === 'completed')
await t('new package is on the customer page', () => anon.customerPage(token), (x) => x!.packages.length === before + 1)
await t('online sale shows in the daily report', () => manager.reportDaily(today), (r: any) => JSON.stringify(r).includes('online'))

console.log('\nPhase 2: offers on WhatsApp')
await t('customer turns offers on from their page', () => anon.setMarketingPreference(token, true))
await t('counter sees it on the profile', () => counter.customer(cid!), (x) => x.marketing_opt_in === true)
await t('counter can switch it off and on (customer asked at the counter)', async () => { await counter.setCustomerMarketing(cid!, false); const a = (await counter.customer(cid!)).marketing_opt_in; await counter.setCustomerMarketing(cid!, true); return [a, (await counter.customer(cid!)).marketing_opt_in] }, ([a, b]) => a === false && b === true)
await t('manager picks a customer group', () => manager.marketingAudience('all', null), (a) => a.some((x) => x.customer_id === cid))
await expectErr('counter staff cannot pull the marketing list', () => counter.marketingAudience('all', null), /manager|owner/i)
const camp = await t('manager creates a campaign', () => manager.createCampaign('Year-end', 'all', null, 'Hi {first_name}, year-end offer! {link}'))
await t('campaign list shows recipients waiting', () => manager.campaigns(), (k) => k.some((x) => x.id === camp && x.total >= 1 && x.pending >= 1))
await t('recipients listed with name and phone', () => manager.campaignRecipients(camp!), (r) => r.some((x) => x.full_name === 'Lim Wei Jie' && x.status === 'pending'))
await expectErr('counter staff cannot send a campaign', () => counter.sendCampaignApi(camp!), /manager|owner|403|permission/i)
const sent = await t('manager sends through WhatsApp Business (whatsapp-send function)', () => manager.sendCampaignApi(camp!), (r) => r.sent >= 1 && r.failed === 0)
await t('Meta template message carries the first name and personal link', async () => metaCalls[metaCalls.length - 1], (m) => m.template.name === 'marvel_promo' && m.template.components[0].parameters[0].text === 'Lim' && m.template.components[0].parameters[1].text === `https://marvel.example/c/${token}`)
await t('everyone marked sent', () => manager.campaignRecipients(camp!), (r) => r.every((x) => x.status === 'sent'))
const camp2 = await t('second campaign to send one by one', () => manager.createCampaign('Manual', 'all', null, 'Hello {first_name}, see you soon {link}'))
await t('mark one recipient as sent by hand', async () => { await manager.markRecipient(camp2!, cid!, 'sent'); return manager.campaignRecipients(camp2!) }, (r) => r.find((x) => x.customer_id === cid)!.status === 'sent')
await t('customer turns offers off from their page', async () => { await anon.setMarketingPreference(token, false); return manager.marketingAudience('all', null) }, (a) => !a.some((x) => x.customer_id === cid))

console.log('\nPhase 2: customer messages')
await t('customer sends a message from their page', () => anon.customerSendMessage(token, 'Hi, can I come at 3pm today?'))
await t('staff inbox shows it as unread', () => counter.chatThreads(), (th) => th.some((x) => x.customer_id === cid && x.unread === 1))
await t('staff open the conversation', () => counter.chatThread(cid!), (m) => m.length === 1 && m[0].sender === 'customer')
await t('opening marks it read', () => counter.chatThreads(), (th) => th.find((x) => x.customer_id === cid)!.unread === 0)
await t('staff reply', () => counter.staffReply(cid!, 'Yes, 3pm is fine. See you!'))
await t('customer sees the reply with the staff name', () => anon.customerChat(token), (m) => m.length === 2 && m[1].sender === 'staff' && !!m[1].staff)
await expectErr('empty message refused', () => anon.customerSendMessage(token, '   '), /message|empty|short/i)

console.log('\nPhase 2: number-plate cameras')
await t('owner adds an entry camera', () => owner.addCamera({ name: 'Entry gate', direction: 'entry', auto_queue: true }))
await t('owner adds an exit camera', () => owner.addCamera({ name: 'Exit gate', direction: 'exit', auto_queue: false }))
const cams = await t('cameras listed', () => manager.cameras(), (c) => c.length === 2)
await t('manager cannot add cameras (no rows added)', async () => { try { await manager.addCamera({ name: 'Rogue', direction: 'entry', auto_queue: false }) } catch { /* refused */ } return owner.cameras() }, (c) => c.length === 2)
const entry = cams!.find((c) => c.direction === 'entry')!
await t('webhook address for the installer', async () => owner.cameraWebhookUrl!(entry.id), (u) => u.includes(`/functions/v1/anpr-webhook?camera=${entry.id}`) && u.includes('<ANPR_WEBHOOK_KEY>'))
const camHit = (plate: string, key = 'cam-key', camId = entry.id) => gw(`anpr-webhook?camera=${camId}&key=${key}`, JSON.stringify({ plate, confidence: 93, time: new Date().toISOString(), id: `${plate}-${Math.random()}` }), { 'content-type': 'application/json' })
await t('camera with the wrong key is refused', async () => (await camHit('ABC1234', 'wrong')).status, (s) => s === 401)
await t('registered car arriving is added to the queue', async () => (await camHit('ABC 1234')).json(), (r: any) => r.outcome === 'queued_customer')
await t('unknown car arriving is added as a walk-in', async () => (await camHit('WXY 9876')).json(), (r: any) => r.outcome === 'queued_new_car')
await t('plate reads listed for the day', () => manager.sightings(today), (v) => v.length >= 2 && v.some((x) => x.plate === 'ABC1234' && x.customer === 'Lim Wei Jie'))
await t('car still in the queue is not flagged yet', () => manager.cameraExceptions(today), (a) => !a.some((x) => x.plate === 'WXY9876'))
const exitCam = cams!.find((c) => c.direction === 'exit')!
await t('walk-in drives off before anything was sold', async () => (await camHit('WXY 9876', 'cam-key', exitCam.id)).json(), (r: any) => r.outcome === 'left_before_ready')
await t('now it is flagged for checking', () => manager.cameraExceptions(today), (a) => a.some((x) => x.plate === 'WXY9876' && /still in the wash queue/.test(x.reason)))
await expectErr('counter staff cannot see camera alerts', () => counter.cameraExceptions(today), /manager|owner/i)
await t('owner switches a camera off', async () => { await owner.updateCamera(entry.id, { active: false }); return owner.cameras() }, (c) => c.find((x) => x.id === entry.id)!.active === false)

console.log('\nPhase 2: condition photos')
const job2 = (await counter.jobs()).find((j) => j.plate === 'ABC1234' && j.status === 'waiting')!
const jpeg = new File([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9])], 'front.jpg', { type: 'image/jpeg' })
await t('counter adds a drop-off photo (upload + record)', () => counter.addJobPhoto(job2.id, 'check_in', jpeg, 'Scratch on rear bumper'))
await t('counter adds a pick-up photo', () => counter.addJobPhoto(job2.id, 'collection', jpeg, ''))
await t('photos listed with private signed links', () => manager.jobPhotos(job2.id), (p) => p.length === 2 && p.every((x) => x.url.includes('/object/sign/job-photos/' + job2.id)) && p[0].note === 'Scratch on rear bumper')
await t('signed link opens the photo', async () => (await fetch((await manager.jobPhotos(job2.id))[0].url)).status, (s) => s === 200)
await expectErr('the public cannot upload photos', () => anon.addJobPhoto(job2.id, 'check_in', jpeg, ''), /staff|unauthor|403|permission/i)
host.close()

console.log('\nNot reachable without the right role')
const raw = createClient(URL_, ANON, { auth: { persistSession: false } })
// Called with their real argument names, so a refusal means "permission denied", not "no such function".
const Z = '00000000-0000-0000-0000-000000000000'
const internal: [string, Record<string, unknown>][] = [
  ['complete_sale_internal', { p_sale_id: Z }],
  ['log_audit', { p_actor: Z, p_action: 'x', p_entity: 'x', p_entity_id: Z }],
  ['import_legacy', { p_branch_id: Z, p_rows: [], p_commit: false }],
  ['record_payment_event', { p_provider: 'test', p_event_key: 'x', p_provider_ref: 'x', p_status: 'paid', p_amount_sen: 1, p_currency: 'MYR', p_body: {} }],
  ['attach_checkout', { p_payment_id: Z, p_provider_ref: 'x', p_url: 'x' }],
  ['admin_create_staff_row', { p_id: Z, p_full_name: 'x', p_role: 'owner', p_branch_id: Z, p_max_discount_sen: 0, p_created_by: Z }],
  ['record_sighting', { p_camera_id: Z, p_event_key: 'x', p_plate: 'X1', p_confidence: 1, p_seen_at: null }],
  ['next_campaign_batch', { p_campaign_id: Z, p_limit: 1 }],
  ['record_campaign_result', { p_campaign_id: Z, p_customer_id: Z, p_ok: true, p_error: null }],
  ['customer_buy_package', { p_token: 'x', p_package_type_id: Z, p_vehicle_id: null, p_provider: 'test' }],
]
const ctrRaw: any = createClient(URL_, ANON, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${jwt({ role: 'authenticated', sub: CNT, aud: 'authenticated' })}` } } })
for (const [fn, args] of internal) for (const [who, cl] of [['public', raw], ['counter staff', ctrRaw]] as const) {
  const { error } = await (cl as any).rpc(fn, args)
  // import_legacy is open to signed-in staff for the owner's Import screen, then refuses anyone else
  const refused = error && (/permission denied/i.test(error.message) || (fn === 'import_legacy' && who === 'counter staff' && /only the owner/i.test(error.message)))
  refused ? ok(`${who} cannot call ${fn}${error && !/permission denied/i.test(error.message) ? ` (${error.message})` : ''}`) : bad(`${who} called ${fn}`, error?.message ?? 'no error')
}
for (const [fn, args] of [['marketing_audience', { p_segment: 'all', p_days: null }], ['chat_threads', {}], ['require_staff', {}]] as const) {
  const { error } = await raw.rpc(fn, args)
  error && /permission denied/i.test(error.message) ? ok(`public cannot call ${fn}`) : bad(`public called ${fn}`, error?.message ?? 'no error')
}
for (const table of ['customers', 'vehicles', 'customer_packages', 'sales', 'audit_log', 'staff', 'reviews', 'chat_messages', 'campaigns', 'campaign_recipients', 'cameras', 'vehicle_sightings', 'job_photos', 'payments']) {
  const { data, error } = await raw.from(table).select('*').limit(1)
  error || (data ?? []).length === 0 ? ok(`anon reads nothing from ${table}`) : bad(`anon read ${table}`, data)
}
const ctr: any = createClient(URL_, ANON, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${jwt({ role: 'authenticated', sub: CNT, aud: 'authenticated' })}` } } })
const { error: e1 } = await ctr.from('customer_packages').update({ uses_remaining: 99 }).eq('customer_id', cid)
const after = (await counter.customer(cid!)).packages[0].uses_remaining
e1 || after !== 99 ? ok(`counter cannot edit a balance directly (${e1?.message ?? 'no rows changed'})`) : bad('balance edited directly', after)
const { error: e2 } = await ctr.from('audit_log').select('*').limit(1)
const { data: al } = await ctr.from('audit_log').select('*').limit(1)
!e2 && (al ?? []).length === 0 ? ok('counter cannot read the audit log') : bad('audit log', e2 ?? al)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
