// A manager sends a marketing campaign through the WhatsApp Business Cloud API.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { supabaseKeys } from '../_shared/keys.ts'
import { senderFromEnv } from '../_shared/messaging.ts'
import { makeWhatsappSendHandler } from '../_shared/handlers.ts'

const env = (k: string) => Deno.env.get(k)
const { url, publishable: anon, secret: service } = supabaseKeys(env)
const admin = createClient(url, service, { auth: { persistSession: false } })

Deno.serve(makeWhatsappSendHandler({
  userRpc: (auth) => {
    const c = createClient(url, anon, { auth: { persistSession: false }, global: { headers: { Authorization: auth } } })
    return (fn, args) => c.rpc(fn, args) as any
  },
  adminRpc: (fn, args) => admin.rpc(fn, args) as any,
  sender: senderFromEnv(env),
  siteUrl: env('PUBLIC_SITE_URL') ?? '',
  allowOrigin: env('PUBLIC_SITE_URL') ?? '*',
}))
