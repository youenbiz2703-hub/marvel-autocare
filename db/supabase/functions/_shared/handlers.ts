// Request handlers for the server functions, written against plain Request /
// Response so they can be tested outside Supabase. The index.ts files only wire
// in the environment and Supabase clients.
import type { PaymentProvider } from './payments.ts'
import { eventKeyFor, keyMatches, parseAnpr } from './anpr.ts'
import type { Sender } from './messaging.ts'

export type RpcResult = { data: any; error: { message: string } | null }
export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<RpcResult>
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function corsHeaders(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}
function json(status: number, body: unknown, origin: string): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...corsHeaders(origin) } })
}
// The Supabase gateway has already verified the token (verify_jwt = true);
// this only reads who the caller is.
export function callerId(authHeader: string | null): string | null {
  try {
    const part = (authHeader ?? '').replace(/^Bearer\s+/i, '').split('.')[1]
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const claims = JSON.parse(atob(b64 + '==='.slice((b64.length + 3) % 4)))
    return typeof claims.sub === 'string' ? claims.sub : null
  } catch { return null }
}

// POST { sale_id } with the staff member's token -> { url, payment_id, amount_sen }
export function makeCreatePaymentHandler(d: {
  provider: PaymentProvider; userRpc: (auth: string) => Rpc; adminRpc: Rpc; siteUrl: string; allowOrigin: string
}) {
  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(d.allowOrigin) })
    if (req.method !== 'POST') return json(405, { error: 'Use POST' }, d.allowOrigin)
    const auth = req.headers.get('authorization')
    if (!auth) return json(401, { error: 'Please sign in' }, d.allowOrigin)
    const body: any = await req.json().catch(() => ({}))
    if (!UUID.test(String(body?.sale_id ?? ''))) return json(400, { error: 'Missing sale' }, d.allowOrigin)
    const started = await d.userRpc(auth)('start_online_payment', { p_sale_id: body.sale_id, p_provider: d.provider.name })
    if (started.error) return json(400, { error: started.error.message }, d.allowOrigin)
    const p = started.data
    let checkout
    try {
      checkout = await d.provider.createCheckout({
        amountSen: p.amount_sen, currency: p.currency, reference: p.reference, purpose: p.purpose,
        name: p.customer_name, phone: p.customer_phone, redirectUrl: d.siteUrl ? `${d.siteUrl.replace(/\/$/, '')}/paid` : undefined,
      })
    } catch (e) {
      return json(502, { error: e instanceof Error ? e.message : 'The payment gateway did not respond' }, d.allowOrigin)
    }
    const saved = await d.adminRpc('attach_checkout', { p_payment_id: p.payment_id, p_provider_ref: checkout.providerRef, p_url: checkout.url })
    if (saved.error) return json(500, { error: 'Could not save the payment link' }, d.allowOrigin)
    return json(200, { payment_id: p.payment_id, url: checkout.url, amount_sen: p.amount_sen }, d.allowOrigin)
  }
}

// Called by the gateway. 401 on a bad signature; 500 only when the database
// failed, so the gateway retries; 200 otherwise (including duplicates).
export function makeWebhookHandler(d: { provider: PaymentProvider; adminRpc: Rpc }) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return new Response('Use POST', { status: 405 })
    const raw = await req.text()
    const parsed = await d.provider.parseWebhook(raw, req.headers)
    if (!parsed.verified) return new Response('invalid signature', { status: 401 })
    if (!parsed.event) return new Response(JSON.stringify({ outcome: 'ignored' }), { status: 200, headers: { 'content-type': 'application/json' } })
    const e = parsed.event
    const r = await d.adminRpc('record_payment_event', {
      p_provider: d.provider.name, p_event_key: e.eventKey, p_provider_ref: e.providerRef, p_status: e.status,
      p_amount_sen: e.amountSen, p_currency: e.currency, p_body: e.body,
    })
    if (r.error) return new Response('database error', { status: 500 })
    return new Response(JSON.stringify({ outcome: r.data }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
}

export interface AuthAdmin {
  invite(email: string, redirectTo: string): Promise<{ id: string }>
  remove(id: string): Promise<void>
  setBanned(id: string, banned: boolean): Promise<void>
}
// POST { action: 'invite', email, full_name, role, branch_id, max_discount_sen }
// POST { action: 'update', staff_id, full_name, role, branch_id, max_discount_sen, active }
export function makeStaffAdminHandler(d: { userRpc: (auth: string) => Rpc; adminRpc: Rpc; authAdmin: AuthAdmin; siteUrl: string; allowOrigin: string }) {
  return async (req: Request): Promise<Response> => {
    const o = d.allowOrigin
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(o) })
    if (req.method !== 'POST') return json(405, { error: 'Use POST' }, o)
    const auth = req.headers.get('authorization')
    if (!auth) return json(401, { error: 'Please sign in' }, o)
    const rpc = d.userRpc(auth)
    const owner = await rpc('assert_owner', {})
    if (owner.error) return json(403, { error: owner.error.message }, o)
    const b: any = await req.json().catch(() => ({}))
    const role = String(b.role ?? '')
    if (!['owner', 'manager', 'counter'].includes(role)) return json(400, { error: 'Choose a role' }, o)
    const branch = b.branch_id ? String(b.branch_id) : null
    const limit = b.max_discount_sen == null ? null : Number(b.max_discount_sen)

    if (b.action === 'invite') {
      const email = String(b.email ?? '').trim().toLowerCase()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: 'Enter a valid email' }, o)
      let user: { id: string }
      try { user = await d.authAdmin.invite(email, d.siteUrl) } catch (e) {
        return json(400, { error: e instanceof Error ? e.message : 'Could not invite this email' }, o)
      }
      const row = await d.adminRpc('admin_create_staff_row', {
        p_id: user.id, p_full_name: b.full_name, p_role: role, p_branch_id: branch, p_max_discount_sen: limit, p_created_by: callerId(auth),
      })
      if (row.error) { await d.authAdmin.remove(user.id).catch(() => {}); return json(400, { error: row.error.message }, o) }
      return json(200, { staff_id: user.id, invited: email }, o)
    }
    if (b.action === 'update') {
      if (!UUID.test(String(b.staff_id ?? ''))) return json(400, { error: 'Missing staff member' }, o)
      const active = b.active !== false
      const upd = await rpc('update_staff', {
        p_staff_id: b.staff_id, p_full_name: b.full_name, p_role: role, p_branch_id: branch, p_max_discount_sen: limit, p_active: active,
      })
      if (upd.error) return json(400, { error: upd.error.message }, o)
      try { await d.authAdmin.setBanned(b.staff_id, !active) } catch {
        return json(200, { ok: true, warning: 'Saved, but the login could not be switched. Check Supabase Auth.' }, o)
      }
      return json(200, { ok: true }, o)
    }
    return json(400, { error: 'Unknown action' }, o)
  }
}

// Customer page: POST { token, package_type_id, vehicle_id? } -> { url }
export function makeCustomerCheckoutHandler(d: { provider: PaymentProvider; adminRpc: Rpc; siteUrl: string; allowOrigin: string }) {
  return async (req: Request): Promise<Response> => {
    const o = d.allowOrigin
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(o) })
    if (req.method !== 'POST') return json(405, { error: 'Use POST' }, o)
    const b: any = await req.json().catch(() => ({}))
    if (typeof b?.token !== 'string' || !/^[a-f0-9]{64}$/.test(b.token)) return json(400, { error: 'This link is not valid' }, o)
    if (!UUID.test(String(b.package_type_id ?? ''))) return json(400, { error: 'Choose a package' }, o)
    if (b.vehicle_id != null && !UUID.test(String(b.vehicle_id))) return json(400, { error: 'Choose one of your cars' }, o)
    const r = await d.adminRpc('customer_buy_package', { p_token: b.token, p_package_type_id: b.package_type_id, p_vehicle_id: b.vehicle_id ?? null, p_provider: d.provider.name })
    if (r.error) return json(400, { error: r.error.message }, o)
    const p = r.data
    let checkout
    try {
      checkout = await d.provider.createCheckout({ amountSen: p.amount_sen, currency: p.currency, reference: p.reference, purpose: p.purpose,
        name: p.customer_name, phone: p.customer_phone, redirectUrl: d.siteUrl ? `${d.siteUrl.replace(/\/$/, '')}/paid` : undefined })
    } catch (e) {
      return json(502, { error: 'The payment page is not available right now. Please try again or pay at the counter.' }, o)
    }
    const saved = await d.adminRpc('attach_checkout', { p_payment_id: p.payment_id, p_provider_ref: checkout.providerRef, p_url: checkout.url })
    if (saved.error) return json(500, { error: 'Could not start the payment' }, o)
    return json(200, { url: checkout.url, sale_id: p.sale_id, amount_sen: p.amount_sen }, o)
  }
}

// Cameras: POST <event> to .../anpr-webhook?camera=<id>&key=<secret>
export function makeAnprHandler(d: { adminRpc: Rpc; key: string }) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return new Response('Use POST', { status: 405 })
    const u = new URL(req.url)
    if (!keyMatches(u.searchParams.get('key') ?? req.headers.get('x-marvel-key'), d.key)) return new Response('unauthorised', { status: 401 })
    const camera = u.searchParams.get('camera') ?? ''
    if (!UUID.test(camera)) return new Response('missing camera id', { status: 400 })
    const raw = await req.text()
    const read = parseAnpr(raw, req.headers.get('content-type') ?? '')
    if (!read) return new Response(JSON.stringify({ outcome: 'no_plate' }), { status: 200, headers: { 'content-type': 'application/json' } })
    const r = await d.adminRpc('record_sighting', {
      p_camera_id: camera, p_event_key: await eventKeyFor(read, camera), p_plate: read.plate,
      p_confidence: Number.isFinite(read.confidence as number) ? read.confidence : null,
      p_seen_at: read.seenAt && !Number.isNaN(Date.parse(read.seenAt)) ? new Date(read.seenAt).toISOString() : null,
    })
    if (r.error) return new Response('database error', { status: 500 })
    return new Response(JSON.stringify({ outcome: r.data }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
}

// Manager: POST { campaign_id } -> sends the next batch on WhatsApp.
export function makeWhatsappSendHandler(d: { userRpc: (auth: string) => Rpc; adminRpc: Rpc; sender: Sender; siteUrl: string; allowOrigin: string; batch?: number }) {
  return async (req: Request): Promise<Response> => {
    const o = d.allowOrigin
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(o) })
    if (req.method !== 'POST') return json(405, { error: 'Use POST' }, o)
    const auth = req.headers.get('authorization')
    if (!auth) return json(401, { error: 'Please sign in' }, o)
    const allowed = await d.userRpc(auth)('assert_manager', {})
    if (allowed.error) return json(403, { error: allowed.error.message }, o)
    const b: any = await req.json().catch(() => ({}))
    if (!UUID.test(String(b?.campaign_id ?? ''))) return json(400, { error: 'Missing campaign' }, o)
    const next = await d.adminRpc('next_campaign_batch', { p_campaign_id: b.campaign_id, p_limit: d.batch ?? 50 })
    if (next.error) return json(400, { error: next.error.message }, o)
    let sent = 0, failed = 0
    for (const r of (next.data ?? []) as any[]) {
      const link = d.siteUrl ? `${d.siteUrl.replace(/\/$/, '')}/c/${r.page_token}` : ''
      let res: { ok: boolean; error?: string }
      try { res = await d.sender.send(r.phone, r.first_name, link) } catch (e) { res = { ok: false, error: e instanceof Error ? e.message : 'send failed' } }
      await d.adminRpc('record_campaign_result', { p_campaign_id: b.campaign_id, p_customer_id: r.customer_id, p_ok: res.ok, p_error: res.error ?? null })
      res.ok ? sent++ : failed++
    }
    return json(200, { sent, failed, more: (next.data ?? []).length === (d.batch ?? 50) }, o)
  }
}
