// The claude.ai artifact host only serves certain file extensions.
// PGlite's .data and .tar.gz files are renamed to .wasm (the bytes are unchanged;
// PGlite fetches them as raw bytes, so the extension does not matter).
import { readdirSync, renameSync, readFileSync, writeFileSync } from 'node:fs'
const dir = new URL('../dist/assets/', import.meta.url)
const files = readdirSync(dir)
const map = {}
for (const f of files) {
  let m
  if ((m = f.match(/^pglite-(.+)\.data$/))) map[f] = `pglite-data-${m[1]}.wasm`
  else if ((m = f.match(/^pgcrypto\.tar-(.+)\.gz$/))) map[f] = `pgcrypto-${m[1]}.wasm`
}
for (const [from, to] of Object.entries(map)) renameSync(new URL(from, dir), new URL(to, dir))
for (const f of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
  let s = readFileSync(new URL(f, dir), 'utf8'); let changed = false
  for (const [from, to] of Object.entries(map)) if (s.includes(from)) { s = s.split(from).join(to); changed = true }
  if (changed) writeFileSync(new URL(f, dir), s)
}
console.log('renamed', map)
