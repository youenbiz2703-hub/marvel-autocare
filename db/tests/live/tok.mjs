import { createHmac } from 'node:crypto'
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const head = b64({ alg: 'HS256', typ: 'JWT' }), body = b64({ exp: Math.floor(Date.now()/1000)+3600, role: 'authenticated', sub: process.argv[2], aud: 'authenticated' })
console.log(`${head}.${body}.${createHmac('sha256','test-secret-test-secret-test-secret-123456').update(`${head}.${body}`).digest('base64url')}`)
