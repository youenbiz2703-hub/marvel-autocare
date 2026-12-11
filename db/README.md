# Marvel Autocare – database and server functions

Runs on Supabase (Postgres). Every write goes through a database function that checks
who is calling, so prices, balances, approvals, payments and campaign lists cannot be
changed from the app directly. Reads are limited by row-level security.

## What's here

| Path | What it is |
| --- | --- |
| `supabase/migrations/…_schema.sql` | Tables and types |
| `supabase/migrations/…_functions.sql` | Core rules: register, sell, use package, approvals, reports, customer page |
| `supabase/migrations/…_security.sql` | Who can see and change what (row-level security and grants) |
| `supabase/migrations/…_import.sql` | Bringing over old SIS customers, cars and balances (owner only, check first, safe to re-run) |
| `supabase/migrations/…_payments_and_staff.sql` | Online payment (gateway-ready, webhook-safe) and owner staff management |
| `supabase/migrations/…_operations.sql` | Prices by car size, the wash queue, end-of-day cash closing |
| `supabase/migrations/…_phase2.sql` | Marketing (opt-in, customer groups, campaigns), customer chat, number-plate cameras and alerts, condition photos (private storage), online purchase from the customer page |
| `supabase/functions/` | Server functions, below |
| `supabase/config.toml` | Which functions check for a Supabase login (see below) |
| `supabase/security_check.sql` | Run after deploying: one row per security problem, none when all is well |
| `supabase/starter_catalogue.sql` | Optional example services and packages, all off sale until the owner sets prices |
| `supabase/seed.sql` | Sample branch, packages and services for development |
| `tests/run_tests.mjs` | 179 checks of the rules plus the security check, in an in-memory Postgres |
| `tests/live/` | The app's live code and the server functions against PostgREST (190 checks) |
| `tests/last_run.txt` | Output of the last full run |

## Server functions

| Function | Called by | Login check | What it does |
|---|---|---|---|
| `payment-create` | Counter staff | Supabase login | Gets a HitPay checkout link for an online sale at the counter |
| `customer-checkout` | Customer page | Off: the customer's link code is checked in the database | Customer buys a package from their own page |
| `payment-webhook` | HitPay | Off: HitPay's signature is checked | Confirms payment; the sale completes and the package appears. Safe to receive twice; wrong amounts are refused; a second payment is flagged for refund |
| `staff-admin` | Owner | Supabase login + owner check | Invite staff, change role/branch/limit, switch logins off |
| `whatsapp-send` | Manager/owner | Supabase login + manager check | Sends the next batch of a campaign through the WhatsApp Business (Meta Cloud) API with an approved template. Never messages anyone twice; skips customers who switched offers off |
| `anpr-webhook` | Number-plate cameras | Off: a secret key in each camera's address | Records plate reads; adds arriving cars to the queue (if that camera is set to); marks ready cars collected when they leave |

Shared code is in `_shared/` (payments, cameras, messaging, keys, handlers) and is what
the tests run. The functions read Supabase's new secret/publishable keys when the
project has them and the older service_role/anon keys otherwise.

## Run the tests

```bash
npm install
npm test                          # database rules + security check
bash tests/live/run.sh            # app live mode + server functions (needs PostgREST v12, see tests/live/README.md)
```

## Put it on Supabase

See `../DEPLOY.md`. In short: run the seven migrations in name order (SQL Editor or
`supabase db push`), run `security_check.sql` (no rows), deploy the functions, set
their secrets.

## The rules, in plain words

- **Prices** come from the price list, by car size where the owner set one. Only the owner changes it.
- **Discounts** need a reason. Counter staff wait for a manager; a manager approves up to
  their own limit and never their own request; the owner approves any amount. Five wrong
  PINs in 10 minutes lock that PIN for 10 minutes.
- **Packages** belong to the customer: "any registered car" or "one named car". Moving a
  one-car package, or adding a car to a customer with an any-car package, needs approval.
- **Using a package** locks the row, so two counters can't use the last wash twice.
- **Online payments** complete the sale only when the gateway confirms the exact amount.
  A customer can have at most 5 unfinished online purchases a day.
- **Staff** work only in their own branch; the owner works everywhere.
- **Reports, marketing lists, camera alerts and expected cash** are for managers (their
  branch) and the owner.
- **Marketing** only reaches customers who agreed to offers. They can switch it off on
  their own page at any time, and are skipped from then on, even in a campaign already made.
- **Customer chat** works from the customer page with no login; limited to 10 messages
  per 10 minutes and 50 a day per customer.
- **Camera alerts** list cars that arrived with no sale or package use that day. A car
  still in the wash queue is not flagged until a camera sees it leave.
- **Photos** are stored privately under the car's queue entry; staff see them through
  links that expire after an hour. Up to 12 per car.
- **Customer page** opens with a 64-character personal link. A manager can reissue it.
- **Audit log** records every sale, package use, approval, failed PIN and staff change.
  Only the owner can read it.

## Known trade-offs

- Counter staff can read sales of registered customers at their own branch (needed for
  the profile), so they could add those up. Branch-wide reports are blocked for them.
- Completed sales cannot be voided from the app. A refund is handled by the owner in
  the gateway dashboard; payments flagged `needs_refund` show which ones.
- Have an experienced developer review the security file before real customer data goes in.
