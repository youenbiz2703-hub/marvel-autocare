// Stands in for the Supabase gateway: /rest/v1 -> PostgREST, /auth/v1/user -> user from the token,
// /functions/v1 -> the function host the test starts on 54322, /storage/v1 -> a tiny in-memory store
// (enough for the app's photo upload and signed links; Supabase's own storage rules are not tested here).
import http from 'node:http'
http.createServer((req, res) => {
  if (req.url.startsWith('/auth/v1/user')) {
    const tok = (req.headers.authorization || '').replace('Bearer ', '')
    const claims = JSON.parse(Buffer.from(tok.split('.')[1] || 'e30', 'base64url').toString())
    res.writeHead(claims.sub ? 200 : 401, { 'content-type': 'application/json' })
    return res.end(JSON.stringify(claims.sub ? { id: claims.sub, aud: 'authenticated', role: 'authenticated', email: claims.email ?? 'x@y.z', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } : { msg: 'no user' }))
  }
  if (req.url.startsWith('/functions/v1/')) {
    const up = http.request({ host: '127.0.0.1', port: 54322, path: req.url.replace('/functions/v1', ''), method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res) })
    up.on('error', (e) => { res.writeHead(502); res.end(String(e)) })
    return req.pipe(up)
  }
  if (req.url.startsWith('/storage/v1/')) return storage(req, res)
  const path = req.url.replace(/^\/rest\/v1/, '') || '/'
  const up = http.request({ host: '127.0.0.1', port: 3001, path, method: req.method, headers: { ...req.headers, host: '127.0.0.1:3001' } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res) })
  up.on('error', (e) => { res.writeHead(502); res.end(String(e)) })
  req.pipe(up)
}).listen(54321, '127.0.0.1', () => console.log('proxy on 54321'))

const objects = new Map()
function storage(req, res) {
  const tok = (req.headers.authorization || '').replace('Bearer ', '')
  const claims = JSON.parse(Buffer.from(tok.split('.')[1] || 'e30', 'base64url').toString())
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    const u = new URL(req.url, 'http://x')
    let m
    if (req.method === 'POST' && (m = u.pathname.match(/^\/storage\/v1\/object\/sign\/([^/]+)$/))) {
      if (claims.role !== 'authenticated') return send(403, { statusCode: '403', error: 'Unauthorized', message: 'staff only' })
      const { paths = [] } = JSON.parse(body.toString() || '{}')
      return send(200, paths.map((p) => (objects.has(`${m[1]}/${p}`) ? { path: p, signedURL: `/object/sign/${m[1]}/${p}?token=t`, error: null } : { path: p, signedURL: null, error: 'Not found' })))
    }
    if (req.method === 'POST' && (m = u.pathname.match(/^\/storage\/v1\/object\/([^/]+)\/(.+)$/))) {
      if (claims.role !== 'authenticated') return send(403, { statusCode: '403', error: 'Unauthorized', message: 'staff only' })
      const key = `${m[1]}/${m[2]}`
      if (objects.has(key)) return send(409, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' })
      objects.set(key, body)
      return send(200, { Id: key, Key: key })
    }
    if (req.method === 'GET' && (m = u.pathname.match(/^\/storage\/v1\/object\/sign\/(.+)$/))) {
      const b = objects.get(m[1]); if (!b) return send(404, { message: 'Not found' })
      res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end(b)
    }
    send(404, { message: 'not handled by the test gateway' })
  })
}
