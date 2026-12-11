// Payment gateway adapters. Runtime-neutral (Web Crypto + fetch), so the same
// code runs in Supabase Edge Functions (Deno) and in the Node tests.
//
// HitPay (docs.hitpayapp.com):
//   create: POST {base}/payment-requests, header X-BUSINESS-API-KEY, form body
//           amount, currency, reference_number, purpose, name, phone, redirect_url
//   confirm: webhook registered in the HitPay dashboard (Developers > Webhook
//           Endpoints, event payment_request.completed). Header Hitpay-Signature =
//           hex HMAC-SHA256 of the raw JSON body, keyed with that webhook's salt.
// Adding another gateway later = one more adapter with the same two methods.

export type PayStatus = 'paid' | 'failed' | 'expired' | 'pending'
export interface CheckoutInput {
  amountSen: number; currency: string; reference: string; purpose: string
  name?: string | null; phone?: string | null; redirectUrl?: string
}
export interface Checkout { providerRef: string; url: string }
export interface PaymentEvent {
  eventKey: string; providerRef: string; status: PayStatus
  amountSen: number | null; currency: string; body: unknown
}
export type WebhookResult = { verified: false } | { verified: true; event: PaymentEvent | null }
export interface PaymentProvider {
  name: 'hitpay' | 'test'
  createCheckout(input: CheckoutInput): Promise<Checkout>
  parseWebhook(rawBody: string, headers: Headers): Promise<WebhookResult>
}

const enc = new TextEncoder()
export async function hmacSha256Hex(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(message)))
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('')
}
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return r === 0
}
export const toSen = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/,/g, ''))
  return Number.isFinite(n) ? Math.round(n * 100) : null
}
export const fromSen = (sen: number): string => (sen / 100).toFixed(2)

function mapHitpayStatus(s: unknown): PayStatus {
  switch (String(s ?? '').toLowerCase()) {
    case 'completed': case 'succeeded': return 'paid'
    case 'failed': return 'failed'
    case 'expired': return 'expired'
    default: return 'pending'
  }
}

export function hitpayProvider(o: { apiKey: string; webhookSalt: string; sandbox: boolean; fetch?: typeof fetch }): PaymentProvider {
  const base = o.sandbox ? 'https://api.sandbox.hit-pay.com/v1' : 'https://api.hit-pay.com/v1'
  const doFetch = o.fetch ?? fetch
  return {
    name: 'hitpay',
    async createCheckout(i) {
      if (!o.apiKey) throw new Error('HitPay API key is not set')
      const form = new URLSearchParams({
        amount: fromSen(i.amountSen), currency: i.currency, reference_number: i.reference, purpose: i.purpose,
      })
      if (i.name) form.set('name', i.name)
      if (i.phone) form.set('phone', i.phone)
      if (i.redirectUrl) form.set('redirect_url', i.redirectUrl)
      const res = await doFetch(`${base}/payment-requests`, {
        method: 'POST',
        headers: { 'X-BUSINESS-API-KEY': o.apiKey, 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' },
        body: form.toString(),
      })
      const body: any = await res.json().catch(() => ({}))
      if (!res.ok || !body?.id || !body?.url) {
        throw new Error(`HitPay did not create the payment (HTTP ${res.status}${body?.message ? `: ${body.message}` : ''})`)
      }
      return { providerRef: String(body.id), url: String(body.url) }
    },
    async parseWebhook(raw, headers) {
      const sig = (headers.get('hitpay-signature') ?? '').trim().toLowerCase()
      if (!o.webhookSalt || !sig) return { verified: false }
      if (!safeEqual(await hmacSha256Hex(o.webhookSalt, raw), sig)) return { verified: false }
      let b: any
      try { b = JSON.parse(raw) } catch { return { verified: true, event: null } }
      const object = (headers.get('hitpay-event-object') ?? 'payment_request').toLowerCase()
      if (object !== 'payment_request' || !b?.id) return { verified: true, event: null }
      const payId = Array.isArray(b.payments) && b.payments[0]?.id ? String(b.payments[0].id) : ''
      return {
        verified: true,
        event: {
          eventKey: `${b.id}:${b.status}:${payId}`, providerRef: String(b.id), status: mapHitpayStatus(b.status),
          amountSen: toSen(b.amount), currency: String(b.currency ?? '').toUpperCase(), body: b,
        },
      }
    },
  }
}

// For staging and tests only: no money moves. Same shapes as HitPay, signed
// with TEST_PAYMENT_SECRET in the X-Test-Signature header.
export function testProvider(o: { secret: string; siteUrl: string }): PaymentProvider {
  return {
    name: 'test',
    async createCheckout(i) {
      const ref = `test_${i.reference}`
      return { providerRef: ref, url: `${o.siteUrl.replace(/\/$/, '')}/test-pay/${encodeURIComponent(ref)}?amount=${fromSen(i.amountSen)}` }
    },
    async parseWebhook(raw, headers) {
      const sig = (headers.get('x-test-signature') ?? '').toLowerCase()
      if (!o.secret || !sig || !safeEqual(await hmacSha256Hex(o.secret, raw), sig)) return { verified: false }
      const b = JSON.parse(raw)
      return { verified: true, event: { eventKey: `${b.id}:${b.status}`, providerRef: String(b.id), status: mapHitpayStatus(b.status), amountSen: toSen(b.amount), currency: String(b.currency ?? 'MYR').toUpperCase(), body: b } }
    },
  }
}

export function providerFromEnv(env: (k: string) => string | undefined): PaymentProvider {
  const which = (env('PAYMENT_PROVIDER') ?? 'hitpay').toLowerCase()
  const site = env('PUBLIC_SITE_URL') ?? ''
  if (which === 'test') return testProvider({ secret: env('TEST_PAYMENT_SECRET') ?? '', siteUrl: site })
  return hitpayProvider({
    apiKey: env('HITPAY_API_KEY') ?? '',
    webhookSalt: env('HITPAY_WEBHOOK_SALT') ?? '',
    sandbox: (env('HITPAY_SANDBOX') ?? 'true').toLowerCase() !== 'false',
  })
}
