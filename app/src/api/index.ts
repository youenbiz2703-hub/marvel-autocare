import type { Api } from './types'
import { createDemoApi } from './demo'
import { createSupabaseApi } from './supabase'

// Live mode when the Supabase settings are present (set them in Vercel),
// otherwise the in-browser demo with sample data.
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
// The public key: the new publishable key (sb_publishable_...) or, on older
// projects, the anon key. Never the secret / service_role key.
const key = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY) as string | undefined

export const api: Api = url && key ? createSupabaseApi(url, key) : createDemoApi()
export * from './types'
