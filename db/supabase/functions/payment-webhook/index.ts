// The payment gateway calls this when a payment completes. Deploy with
// JWT verification OFF (the gateway has no Supabase login); the request is
// trusted only if its signature matches the webhook salt.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { supabaseKeys } from '../_shared/keys.ts'
import { providerFromEnv } from '../_shared/payments.ts'
import { makeWebhookHandler } from '../_shared/handlers.ts'

const env = (k: string) => Deno.env.get(k)
const { url, secret } = supabaseKeys(env)
const admin = createClient(url, secret, { auth: { persistSession: false } })

Deno.serve(makeWebhookHandler({
  provider: providerFromEnv(env),
  adminRpc: (fn, args) => admin.rpc(fn, args) as any,
}))
