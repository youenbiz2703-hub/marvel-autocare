// Supabase is replacing the anon / service_role keys with publishable / secret
// keys (sb_publishable_..., sb_secret_...). Functions get both kinds in their
// environment: the new ones as JSON objects keyed by name ({"default": "..."}),
// the old ones as plain strings. Use the new key when the project has one.
type Env = (k: string) => string | undefined

function pick(env: Env, jsonVar: string, legacyVar: string): string {
  try {
    const all = JSON.parse(env(jsonVar) ?? '{}')
    const v = all?.default ?? Object.values(all ?? {})[0]
    if (typeof v === 'string' && v) return v
  } catch { /* not set or not JSON: fall back */ }
  return env(legacyVar) ?? ''
}

export function supabaseKeys(env: Env) {
  const keys = {
    url: env('SUPABASE_URL') ?? '',
    secret: pick(env, 'SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'),
    publishable: pick(env, 'SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY'),
  }
  if (!keys.url || !keys.secret) throw new Error('SUPABASE_URL and a secret key must be available to this function')
  return keys
}
