// Number-plate cameras post here. Deploy with JWT verification OFF; each camera
// URL carries ?camera=<id>&key=<ANPR_WEBHOOK_KEY>.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { supabaseKeys } from '../_shared/keys.ts'
import { makeAnprHandler } from '../_shared/handlers.ts'

const env = (k: string) => Deno.env.get(k)
const { url, secret } = supabaseKeys(env)
const admin = createClient(url, secret, { auth: { persistSession: false } })

Deno.serve(makeAnprHandler({ adminRpc: (fn, args) => admin.rpc(fn, args) as any, key: env('ANPR_WEBHOOK_KEY') ?? '' }))
