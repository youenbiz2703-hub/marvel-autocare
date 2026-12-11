# Live-mode tests (app ↔ PostgREST ↔ Postgres)

Runs the app's real live-mode code (`app/src/api/supabase.ts`, with the same
supabase-js version the app ships) and the server functions' shared code against
PostgREST, the API layer Supabase uses, on top of all the migrations.

- `live.test.ts` (139 checks): every screen's calls as counter staff, manager, owner
  and a customer with no login. Phase 2 included: online purchase through the
  `customer-checkout` and `payment-webhook` functions, marketing and the
  `whatsapp-send` function, customer chat, cameras through `anpr-webhook`, photo
  upload and signed links. Ends by checking that internal functions return
  "permission denied" for the public and for counter staff, and that the public reads
  nothing from any table.
- `functions.test.ts` (51 checks): HitPay request format and webhook signatures,
  retries and wrong amounts, staff invites, customer purchase, camera key and formats
  (JSON, Hikvision XML), WhatsApp template payloads, and the Supabase key handling.

HitPay and Meta are replaced by fakes that record what would have been sent.

## Run

Needs Node 20+ and the PostgREST v12 binary
(github.com/PostgREST/postgrest/releases, e.g. `postgrest-v12.2.3-linux-static-x64.tar.xz`).

```bash
POSTGREST=/path/to/postgrest bash run.sh
```

`run.sh` installs what it needs, then for each suite starts a fresh database
(`server.mjs`, PGlite on port 5433), PostgREST (`pgrst.conf`, port 3001) and
`proxy.mjs` (port 54321), which stands in for the Supabase gateway: it passes
`/rest/v1` to PostgREST, answers `/auth/v1/user` from the token, forwards
`/functions/v1` to the functions the test runs, and keeps uploaded photos in memory.

The JWT secret in `pgrst.conf` and the tests is for these tests only.

## Not covered here

- Supabase Auth sign-in, invite and password-reset emails: test with one staff account
  on the real project.
- Supabase Storage's own policies: the migration's storage block was run against mock
  storage tables (private bucket, staff-only read and upload, safe to re-run); confirm
  on the real project that the `job-photos` bucket shows as private.
- The real HitPay sandbox, Meta API and cameras: see the go-live steps in `DEPLOY.md`.
