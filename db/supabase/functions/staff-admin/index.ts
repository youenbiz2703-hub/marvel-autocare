// The owner invites staff and changes their access. Deploy with JWT verification on.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { supabaseKeys } from '../_shared/keys.ts'
import { makeStaffAdminHandler } from '../_shared/handlers.ts'

const env = (k: string) => Deno.env.get(k)
const { url, publishable: anon, secret: service } = supabaseKeys(env)
const admin = createClient(url, service, { auth: { persistSession: false } })

Deno.serve(makeStaffAdminHandler({
  userRpc: (auth) => {
    const c = createClient(url, anon, { auth: { persistSession: false }, global: { headers: { Authorization: auth } } })
    return (fn, args) => c.rpc(fn, args) as any
  },
  adminRpc: (fn, args) => admin.rpc(fn, args) as any,
  authAdmin: {
    async invite(email, redirectTo) {
      const { data, error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo })
      if (error || !data.user) throw new Error(error?.message ?? 'Invite failed')
      return { id: data.user.id }
    },
    async remove(id) { await admin.auth.admin.deleteUser(id) },
    async setBanned(id, banned) {
      const { error } = await admin.auth.admin.updateUserById(id, { ban_duration: banned ? '876000h' : 'none' } as any)
      if (error) throw new Error(error.message)
    },
  },
  siteUrl: env('PUBLIC_SITE_URL') ?? '',
  allowOrigin: env('PUBLIC_SITE_URL') ?? '*',
}))
