# Marvel Autocare: going live

Step-by-step for when the hosting and payment gateway details are ready. Everything
is in this repository. Sections 1–5 are Phase 1 plus online payment (about one to two
hours); section 6 switches on the Phase 2 services, each of which can go live on its own.

**Rule for every step:** passwords, the database password, the Supabase secret /
service_role key, the HitPay API key and webhook salt, the WhatsApp token and the
camera key are typed straight into the Supabase, Vercel, HitPay or Meta settings.
Never into WhatsApp, email, a chat, or a file in this repository.

## 0. Accounts (in Marvel's name)

| Service | Plan | Why |
|---|---|---|
| GitHub | Free | Holds this code (private repository). |
| Supabase | Pro (about US$25/month) | Database, staff logins, server functions, photo storage. Pro includes daily backups kept 7 days; the free plan has none. Region: Singapore. |
| Vercel | Pro (about US$20/month per member) | Hosts the app. The free Hobby plan is for non-commercial use only. |
| HitPay | Per transaction | Payment gateway (or another provider Marvel chooses; see section 5). |
| Meta Business + WhatsApp Business Platform | Per message | Only for sending campaigns automatically (section 6). Not needed for one-by-one sending. |

## 1. Database (Supabase)

1. Create the project: Singapore region, a strong database password kept in a password manager.
2. Run the files in `db/supabase/migrations/` **in name order** (seven files), either in
   SQL Editor or with the CLI (`supabase link`, then `supabase db push` from `db/`).
   Optionally run `db/supabase/starter_catalogue.sql` for an example price list (all off
   sale until prices are set).
3. SQL Editor: run `db/supabase/security_check.sql`. It must return **no rows**.
4. Storage: check there is a bucket `job-photos` and that it is **not** public (the last
   migration creates it).
5. Authentication → Providers: keep Email on, turn **off** "Allow new users to sign up"
   (staff are only added by the owner). Authentication → URL Configuration: set Site URL
   to the app's address (section 3).
6. Create the first owner: Authentication → Users → Add user (Dennis's email, "Send invite").
   Then in SQL Editor (replace the email):

   ```sql
   insert into public.branches (code, name, is_hq) values ('HQ', 'Marvel Autocare HQ', true);
   insert into public.staff (id, full_name, role)
   select id, 'Dennis', 'owner' from auth.users where email = 'dennis@example.com';
   ```

   Everyone else is added by Dennis from the app (Packages and staff → Add staff).

## 2. Server functions

With the Supabase CLI, from the `db` folder:

```bash
supabase login
supabase link --project-ref <project-ref>
supabase secrets set PUBLIC_SITE_URL=https://<app address> PAYMENT_PROVIDER=hitpay HITPAY_SANDBOX=true
supabase secrets set HITPAY_API_KEY=<from HitPay> HITPAY_WEBHOOK_SALT=<from the HitPay webhook>
supabase secrets set ANPR_WEBHOOK_KEY=<a long random string> WHATSAPP_MODE=test
supabase functions deploy
```

`supabase functions deploy` deploys all six functions with the login settings in
`supabase/config.toml`: `payment-webhook`, `anpr-webhook` and `customer-checkout` do
not require a Supabase login (they check a gateway signature, a camera key and the
customer's link code instead); the other three require a staff login.

The functions find the project's keys by themselves: Supabase gives every function its
URL and keys (the new secret/publishable keys, or the older service_role/anon keys).
Nothing to set for those.

A long random string for `ANPR_WEBHOOK_KEY`: `openssl rand -hex 24`.

## 3. App (Vercel)

1. Import the GitHub repository. Root directory `app`. Build `npm run build`, output `dist`.
2. Environment variables (see `app/.env.example`):
   - `VITE_SUPABASE_URL` = the project URL
   - `VITE_SUPABASE_PUBLISHABLE_KEY` = the **publishable** key (`sb_publishable_...`).
     On an older project without one, set `VITE_SUPABASE_ANON_KEY` to the anon public key
     instead. Never the secret or service_role key.
   - `VITE_PUBLIC_URL` = the app's address (used in customer QR codes, links and messages)
3. Deploy, then add Marvel's domain if they have one. `app/vercel.json` already routes
   customer links (`/c/...`) and the payment return page (`/paid`) and sets safe headers.

## 4. Load the real data

1. Sign in as Dennis. Packages and staff: add the real packages, services, size prices and
   promotions; switch off the sample ones. Add staff.
2. Each manager signs in, opens My account and sets an approval PIN.
3. Import old data: run the SIS export (see `tools/README.md`), check the file, fix
   problem rows, import. Dennis spot-checks 10 customers' balances. Imported customers
   are marked until counter staff confirm the privacy notice with them.

## 5. Payment gateway

1. HitPay dashboard (sandbox first): Developers → API keys (copy the API key into the
   Supabase secret). Developers → Webhook Endpoints → New webhook:
   URL `https://<project-ref>.supabase.co/functions/v1/payment-webhook`, event
   `payment_request.completed`. Copy **that webhook's salt** into `HITPAY_WEBHOOK_SALT`
   (it is not the salt next to the API key).
2. Test on sandbox, both ways:
   - Counter: sell a package with "Online (QR link)", pay on the sandbox page, and check
     the sale completes by itself and the package appears.
   - Customer: open a customer's page, Buy a package, pay on the sandbox page. HitPay
     sends them back to `/paid`, which returns them to their page; the package appears
     within a few seconds of HitPay's confirmation.
3. Switch to live: production API key and webhook salt, `HITPAY_SANDBOX=false`,
   `supabase functions deploy`, and make one small real payment.
4. If Marvel picks a different gateway, add an adapter next to `hitpayProvider` in
   `db/supabase/functions/_shared/payments.ts` (two functions: create a checkout,
   check a webhook). Nothing else changes.

## 6. Phase 2 services

These screens work as soon as sections 1–3 are done: **Messages** (customer chat),
**Marketing** with one-by-one WhatsApp sending (each message opens in the staff member's
own WhatsApp, ready to send), **condition photos** in the wash queue, and **online
purchase** on the customer page (after section 5). Only customers who agreed to offers
are ever included in marketing, and they can switch it off on their own page.

### Sending campaigns automatically (WhatsApp Business Platform)

1. In Meta Business Manager, set up WhatsApp Business Platform (Cloud API) with
   Marvel's business number. This number can no longer be used in the normal WhatsApp app.
2. Create a message template, category Marketing, named `marvel_promo` (or another name,
   see below), language English, body with two variables, for example:
   `Hi {{1}}, it's been a while! Show this for 10% off your next wash this month: {{2}}`
   ({{1}} is the customer's first name, {{2}} their personal page link). Wait for approval.
3. Create a permanent access token (a system user with WhatsApp permissions), then:

   ```bash
   supabase secrets set WHATSAPP_MODE=live WHATSAPP_TOKEN=<token> WHATSAPP_PHONE_NUMBER_ID=<id> \
     WHATSAPP_TEMPLATE=marvel_promo WHATSAPP_TEMPLATE_LANG=en
   supabase functions deploy whatsapp-send
   ```

4. Test: make a campaign to a group containing only staff phone numbers who agreed to
   offers, press "Send all through WhatsApp Business", and check the messages arrive.

Until this is set up, `WHATSAPP_MODE=test` makes that button mark messages as sent
without sending anything, so use one-by-one sending instead. Meta charges per
marketing message; check current Malaysian rates before large campaigns.

### Number-plate cameras

1. Install number-plate (ANPR/LPR) cameras at the entry and the exit. Cameras that can
   send an HTTP POST for each plate read work directly: Hikvision (its
   `EventNotificationAlert` XML, including multipart uploads) or any camera or gateway
   that can send JSON like `{"plate": "ABC1234", "confidence": 93, "seen_at": "2026-12-11T09:30:00+08:00", "event_id": "..."}`.
   Other formats need a small addition in `db/supabase/functions/_shared/anpr.ts`.
2. Owner: Cameras → add "Entry gate" (entry) and "Exit gate" (exit). For the first week,
   leave "Add arriving cars to the queue" off to check how well plates are read.
3. Each camera's address is shown under it in the Cameras screen. Give the installer
   that address with `<ANPR_WEBHOOK_KEY>` replaced by the real key:
   `https://<project-ref>.supabase.co/functions/v1/anpr-webhook?camera=<camera id>&key=<key>`
   (cameras that can set a header can send the key as `x-marvel-key` instead).
4. Check plate reads appear in Cameras, then switch on adding to the queue if wanted.
   The exit camera marks "ready" cars as collected. Managers check the
   "Washed with no sale or package use" list each day.

## 7. Before handover

- [ ] `security_check.sql` returns no rows on the live database
- [ ] Storage bucket `job-photos` is private
- [ ] Staff sign-in, invite email and password reset work
- [ ] One sale of each kind: cash, discount with manager PIN, online payment, and an SUV/MPV price
- [ ] A customer buys a package from their own page and it appears after payment
- [ ] A car through the wash queue with drop-off and pick-up photos (check in, start, ready, WhatsApp, collected)
- [ ] A customer message from the customer page gets a reply from the Messages screen
- [ ] A campaign to staff phones, sent one by one (and through the API if set up)
- [ ] Customer switches offers off on their page and drops out of marketing groups
- [ ] Cameras (if installed): plate reads appear; a car with no sale shows in the alert list
- [ ] A manager closes the day in Reports
- [ ] A customer link and QR code open the customer page on a phone
- [ ] Owner downloads the backup files once (Packages and staff → Back up the data)
- [ ] Supabase → Database → Backups shows a daily backup

## Tests

```bash
cd db && npm install && npm test             # 179 checks of the rules + security check
bash db/tests/live/run.sh                    # 139 app + 51 server-function checks through PostgREST
cd app && npm run build:artifact && python3 e2e/serve.py &   # then e2e/flow*.py, see app/e2e/README.md
```

All three run on every push to GitHub (`.github/workflows/ci.yml`), except the browser tests.
