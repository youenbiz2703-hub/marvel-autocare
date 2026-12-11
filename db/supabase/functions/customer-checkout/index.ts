// The customer page asks for a payment link to buy a package. The customer has
// no login: the request carries their personal link code, checked in the database.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { supabaseKeys } from '../_shared/keys.ts'
import { providerFromEnv } from '../_shared/payments.ts'
import { makeCustomerCheckoutHandler } from '../_shared/handlers.ts'

const env = (k: string) => Deno.env.get(k)
const { url, secret } = supabaseKeys(env)
const admin = createClient(url, secret, { auth: { persistSession: false } })

Deno.serve(makeCustomerCheckoutHandler({
  provider: providerFromEnv(env),
  adminRpc: (fn, args) => admin.rpc(fn, args) as any,
  siteUrl: env('PUBLIC_SITE_URL') ?? '',
  allowOrigin: env('PUBLIC_SITE_URL') ?? '*',
}))
