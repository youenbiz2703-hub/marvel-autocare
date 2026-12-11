// WhatsApp messages for marketing campaigns, through the WhatsApp Business
// Cloud API (Meta). Messages a business starts must use a template approved in
// WhatsApp Manager; ours takes two body values: {{1}} first name, {{2}} link.
// WHATSAPP_MODE=test sends nothing and reports success (for staging).

export interface Sender { send(toPhone: string, firstName: string, link: string): Promise<{ ok: boolean; error?: string }> }

export const toInternational = (phone: string) => phone.replace(/\D/g, '').replace(/^0/, '60')

export function whatsappCloudSender(o: {
  token: string; phoneNumberId: string; template: string; language: string; version?: string; fetch?: typeof fetch
}): Sender {
  const doFetch = o.fetch ?? fetch
  const url = `https://graph.facebook.com/${o.version ?? 'v21.0'}/${o.phoneNumberId}/messages`
  return {
    async send(toPhone, firstName, link) {
      const res = await doFetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${o.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp', to: toInternational(toPhone), type: 'template',
          template: { name: o.template, language: { code: o.language },
            components: [{ type: 'body', parameters: [{ type: 'text', text: firstName || 'there' }, { type: 'text', text: link }] }] },
        }),
      })
      if (res.ok) return { ok: true }
      const b: any = await res.json().catch(() => ({}))
      return { ok: false, error: b?.error?.message ?? `HTTP ${res.status}` }
    },
  }
}

export function senderFromEnv(env: (k: string) => string | undefined): Sender {
  if ((env('WHATSAPP_MODE') ?? 'test') === 'test') return { async send() { return { ok: true } } }
  return whatsappCloudSender({
    token: env('WHATSAPP_TOKEN') ?? '', phoneNumberId: env('WHATSAPP_PHONE_NUMBER_ID') ?? '',
    template: env('WHATSAPP_TEMPLATE') ?? 'marvel_promo', language: env('WHATSAPP_TEMPLATE_LANG') ?? 'en', version: env('WHATSAPP_API_VERSION'),
  })
}
