# Marvel Autocare – app

React + TypeScript front end for the whole system (Phase 1 and Phase 2): counter,
wash queue, selling with manager-approved discounts, reports and day closing, owner
settings, data import, customer messages, marketing, cameras, condition photos, and
the customer's own page (balances, online purchase, chat, reviews, offers on/off).

## Two modes

| Mode | When | Data |
|---|---|---|
| Demo | No Supabase settings | A real Postgres database (PGlite) runs inside the browser, loaded with the same SQL migrations as production (`../db/supabase/migrations`). Sample data, nothing saved. Payments, WhatsApp sending and camera reads are simulated. |
| Live | `VITE_SUPABASE_URL` and a public key set | Marvel's Supabase project. Staff sign in with email and password. |

Both modes run the same database functions, so the rules are identical.

## Run it

```bash
npm install
npm run dev          # demo mode at http://localhost:5173
npm run build        # type-check and build to dist/
```

For live mode, copy `.env.example` to `.env.local` and fill it in. Only the **public**
key goes in the app: the publishable key (`sb_publishable_...`), or the anon key on
older projects. The secret / service_role key and the database password never go in
the app, in git or in any chat.

## Demo logins

Use the "Signed in as" menu at the top. Manager PIN 2468, owner PIN 1357 (demo only).

## Screens and who sees them

| Screen | Counter | Manager | Owner |
|---|---|---|---|
| Customers (search, profile, use a wash, add car, offers switch) | ✓ | ✓ | ✓ |
| Wash queue (check in, start, ready, collected, condition photos) | ✓ | ✓ | ✓ |
| Register, Sell (receipt, online payment QR), Approvals | ✓ | ✓ | ✓ |
| Messages (customer chat) | ✓ | ✓ | ✓ |
| Reports (daily sales, reviews, day closing) | | ✓ | ✓ |
| Marketing (customer groups, campaigns, WhatsApp) | | ✓ | ✓ |
| Cameras (plate reads, "washed with no sale" alerts) | | ✓ | ✓ (adds cameras) |
| Packages and staff, Import old data | | | ✓ |

The customer page is public at `/c/<personal code>`; staff preview it from a customer's
profile (Customer page & QR → Preview).

## Layout

```
src/api/types.ts      shared types and the Api interface
src/api/demo.ts       in-browser Postgres (PGlite) implementation + sample data
src/api/supabase.ts   Supabase implementation (tested end to end, see ../db/tests/live)
src/screens/          Counter, Queue (with photos), Register, Sell, Approvals, Inbox, Reports,
                      Marketing, Cameras, Settings, Import, Account, CustomerLink (QR),
                      CustomerPage + CustomerExtras (buy online, chat, offers), SignIn
src/App.tsx           navigation, roles, public routes (/c/<code>, /paid)
src/csv.ts            reading the old-data sheet (CSV or rows pasted from Excel)
e2e/                  browser tests (Playwright), see e2e/README.md
```

## Addresses the app answers

- `/` staff app (sign in)
- `/c/<64-character code>` a customer's own page, no login
- `/paid` where the payment gateway sends people back after paying. A customer who
  started from their page goes straight back to it (remembered in their browser only);
  anyone else sees a short thank-you.

`vercel.json` routes these to the app and sets headers that stop the page being framed
or leaking the customer link through the referrer.

## Deploy

Vercel: import the GitHub repo, root directory `app`, build command `npm run build`,
output `dist`, and add the variables from `.env.example`. Full steps: `../DEPLOY.md`.

`npm run build:artifact` is only for the hosted demo preview: it renames two PGlite
files so that host will serve them.
