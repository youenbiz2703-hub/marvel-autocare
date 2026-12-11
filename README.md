# Marvel Autocare system

Car wash management for Marvel Autocare: one central database with live package
balances, the counter and wash queue, staff permissions with manager-approved discounts,
sales reports with search by plate, phone or name, online payment, and each customer's
own page. Phase 2 adds online package purchase, WhatsApp marketing, customer chat,
number-plate cameras and condition photos.

## Try it without any setup

```bash
cd app && npm install && npm run dev        # http://localhost:5173
```

With no Supabase settings the app runs in **demo mode**: a real Postgres database runs
in the browser with the same migrations as production and sample data. Use "Signed in
as" to switch between counter staff, manager (PIN 2468) and owner (PIN 1357).

## What it does

| Area | Phase 1 | Phase 2 |
|---|---|---|
| Customers | Register (with privacy consent), search by plate/phone/name, cars, packages with live balances, history | Offers on/off per customer |
| Selling | Price list with SUV/MPV prices, discounts with a reason and manager approval (on their phone or by PIN), receipts, online payment by QR (HitPay) | Customers buy packages online from their own page |
| Operations | Wash queue (waiting → washing → ready → collected), WhatsApp "car ready" message, day closing with expected cash | Condition photos at drop-off and pick-up; number-plate cameras add arriving cars to the queue and mark leaving cars collected |
| Control | Roles (counter, manager, owner) by branch, approval PINs with lockout, audit log, daily reports, reviews | "Washed with no sale or package use" alerts from the cameras |
| Customers' own page | Balances, promotions, review, personal link and QR code | Buy a package, message the shop, offers switch |
| Marketing | | Customer groups (not visited lately, package expiring, almost used up, no package), campaigns sent one by one through staff WhatsApp or automatically through the WhatsApp Business API |
| Data | Import from the old SIS (checked first, safe to re-run), backup download | |

## How it fits together

```
 Staff tablets / PCs ─┐                      ┌─ Supabase (Singapore)
 Customers' phones ───┼─ app (Vercel) ───────┤   Postgres: tables, rules as functions, row-level security
                      │   React, static      │   Auth: staff logins
                      │                      │   Storage: private condition photos
 HitPay ──────────────┼──────────────────────┤   Server functions: payment-create, customer-checkout,
 Number-plate cameras ┤                      │   payment-webhook, staff-admin, whatsapp-send, anpr-webhook
 WhatsApp (Meta) ◄────┘                      └─
```

The app holds only the public key. Every change goes through a database function that
checks the caller's role and branch; tables cannot be written directly. Payment, camera
and messaging providers talk only to the server functions, which check signatures or keys.

## Folders

| Folder | What's in it |
|---|---|
| `app/` | The web app (staff screens and the customer page). See `app/README.md`. |
| `db/` | Database migrations, server functions, security check and tests. See `db/README.md`. |
| `tools/` | `sis_export.py`: exports customers, cars and balances from the old SIS for import. |
| `DEPLOY.md` | Going live step by step, including the handover checklist. |

## Tests

| Suite | Checks | Command |
|---|---|---|
| Database rules + security check (in-memory Postgres) | 179 | `cd db && npm install && npm test` |
| App live mode through PostgREST | 139 | `bash db/tests/live/run.sh` (needs PostgREST v12) |
| Server functions through PostgREST | 51 | (same command) |
| Browser runs on the demo (Playwright) | 4 flows | see `app/e2e/README.md` |

Last full run: 11 December 2026, all passing (`db/tests/last_run.txt`). The six server
functions also type-check under Deno (`deno check`), the runtime Supabase uses. GitHub
Actions runs the first three suites and the app build on every push.

## Security notes

- Secrets (database password, Supabase secret/service_role key, HitPay key and salt,
  WhatsApp token, camera key) live only in the Supabase, Vercel, HitPay and Meta settings.
  None are in this repository; the JWT secret in `db/tests/live/pgrst.conf` is test-only.
- `.env.local` and other `.env` files are ignored by git; `app/.env.example` lists the names.
- Customer data never goes in this repository or in chat groups.
