# Annastalgia

An art shop with a real backend:

- **Website** (this folder) — static pages on GitHub Pages.
- **Backend** (`supabase/`) — database, admin login, email sending, and
  Stripe/PayPal order recording, hosted on your Supabase project.
- **Admin view** — `yourdomain.com/admin.html`: accept or decline commissions,
  update orders, manage products, open/close commissions, see the email log.

Until the backend is connected the site still works as a preview, using the
sample files in `data/`.

> **Status:** the database rules, server functions and admin view were tested
> locally against a mock backend. They have **not** been run against live
> Supabase, Stripe, PayPal or Resend accounts. Do the whole setup in
> Stripe **test mode** and the PayPal **sandbox** first, and place a test
> order through each before going live.

## What happens automatically

| Event | Customer gets | You get |
|---|---|---|
| Commission request sent | Confirmation email + private tracking code | Email with the request; it appears as **pending** in the admin view |
| You accept / decline | Acceptance (with your message and quote) or a polite decline | — |
| You update a commission stage | Update email (optional tick box) | — |
| Stripe or PayPal payment | Order confirmation + tracking code | "New order" email; order appears in admin; one-of-a-kind piece is marked **sold** |
| Same original bought twice | — | "[ACTION NEEDED] double sale" email and a flag on the order |
| You mark an order shipped | Shipping email with carrier link (optional) | — |

Customers reply to any of these emails and the reply lands in your normal
inbox (the `ADMIN_EMAIL` address). The admin view does **not** show incoming
mail; your mailbox does.

## Backend setup (one time, about an hour)

You need: a Supabase account, a Resend account, your domain, and the
[Supabase CLI](https://supabase.com/docs/guides/cli).

### 1. Email
1. Create the shop mailbox (e.g. `hello@yourdomain.com`) with your registrar's
   email, Zoho, Proton or Google Workspace. This is where customers reach you.
2. In Resend, add and verify your domain (it gives you SPF/DKIM DNS records)
   and create an API key. Verified sending is what keeps your emails out of spam.

### 2. Supabase project
1. Create a project. Save the database password in your password manager.
2. **Authentication → Sign In / Providers:** turn **off** "Allow new users to
   sign up". Keep email + password on. Make sure TOTP multi-factor is enabled.
3. **Authentication → Users → Add user:** create your admin login with a long
   unique password.
4. From this folder:
   ```
   supabase link --project-ref YOUR_PROJECT_REF
   supabase db push
   ```
5. SQL editor — make that user an admin (and optionally load sample products
   by pasting `supabase/seed.sql`):
   ```sql
   insert into public.admins (user_id)
   select id from auth.users where email = 'you@yourdomain.com';
   ```

### 3. Secrets (stored in Supabase, never in this repository)
```
supabase secrets set \
  SITE_ORIGIN=https://yourdomain.com \
  EMAIL_FROM="Annastalgia <hello@yourdomain.com>" \
  ADMIN_EMAIL=hello@yourdomain.com \
  RESEND_API_KEY=re_... \
  TRACK_PEPPER=$(openssl rand -hex 32) \
  STRIPE_WEBHOOK_SECRET=whsec_... \
  PAYPAL_CLIENT_ID=... PAYPAL_CLIENT_SECRET=... PAYPAL_WEBHOOK_ID=...
supabase functions deploy
```
`SITE_ORIGIN` must match the address bar exactly (no trailing slash, and pick
either `www` or no `www`). For PayPal sandbox testing also set
`PAYPAL_API_BASE=https://api-m.sandbox.paypal.com`.

### 4. Stripe
- **Developers → Webhooks → Add endpoint:**
  `https://YOUR_PROJECT_REF.supabase.co/functions/v1/stripe-webhook`, events
  `checkout.session.completed` and `checkout.session.async_payment_succeeded`.
  Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.
- For each product create a **Payment Link**: collect the shipping address, and
  for originals set "limit the number of payments" to 1.
- In the admin view's product form enter both the link URL and its **ID**
  (`plink_…`, shown in the Stripe dashboard URL for that link). The ID is how a
  payment is matched to a product.

### 5. PayPal
- developer.paypal.com → create a **Live** app → client ID and secret.
- Add a webhook to
  `https://YOUR_PROJECT_REF.supabase.co/functions/v1/paypal-webhook` for
  **Payment capture completed**; copy the webhook ID into `PAYPAL_WEBHOOK_ID`.
- Create a payment link/button per product. In the admin product form set
  **PayPal item name** to exactly the item name used in PayPal.
- This is the least certain integration: PayPal's hosted links vary in what
  item details they report. If a payment cannot be matched, the order still
  appears, flagged "could not match", and nothing is lost — but verify with a
  sandbox purchase.

### 6. Connect the website
```
python3 tools/configure.py https://YOUR_PROJECT_REF.supabase.co YOUR_PUBLISHABLE_KEY
```
Use the **publishable / anon** key only. Commit and push. Then open
`/admin.html`, sign in, and set up your authenticator app when prompted
(two-factor is mandatory; the admin data will not load without it).

## Everyday use

| To change… | Where |
|---|---|
| Accept / decline / update commissions | Admin → Commissions |
| Orders, shipping updates, manual orders | Admin → Orders |
| Products, prices, sold status | Admin → Products |
| Commissions open/closed, announcement bar | Admin → Settings |
| Product photos | Upload to `assets/img/` on GitHub, then type the path in the product form |
| About page, contact email, Instagram | `data/settings.json` on GitHub |
| Portfolio (My Work) | `data/portfolio.json` on GitHub |
| Policies | `policies.html` — a DRAFT template; replace the bracketed parts |
| Colors | top of `assets/css/styles.css` |

Portfolio entry format:
```json
[{ "title": "Pink Sky", "image": "assets/img/pink-sky.jpg", "alt": "Painting of a pink sky", "medium": "Acrylic", "year": 2026 }]
```

## Going live on GitHub Pages

1. Push this folder to a repository → Settings → Pages → deploy from `main`.
2. Add your custom domain there and create the DNS records GitHub shows.
   Point DNS at GitHub; do not use registrar "URL forwarding" (it breaks HTTPS).
3. Tick **Enforce HTTPS**, and verify the domain in your GitHub account settings.

Local preview: `python3 -m http.server` then http://localhost:8000.

## Security

No system is immune to everything. This is what is in place, and what is not.

| Threat | Defence |
|---|---|
| SQL injection | No SQL is built from user input. All queries are parameterised by the Supabase client; inputs are length-limited and validated first, and the database has its own CHECK constraints. |
| XSS / HTML injection | Strict Content-Security-Policy (scripts only from this site, no inline code) + Trusted Types. Every value is rendered as text. Emails are plain text. Links and image paths are allowlisted. |
| CSRF | No cookies. Server functions require a JSON content type and your exact site origin; admin calls need a bearer token held only in page memory. |
| Broken access control | Row Level Security on every table. The public can read only published products and settings. Customer data needs an admin on the `admins` list **with two-factor**. Customer-data writes happen only inside server functions. |
| Account takeover | No customer accounts. One admin login: sign-ups disabled, long password, mandatory authenticator code, session never saved to disk. |
| Rate limits / abuse | Enforced in the database: commission requests 3/hour per visitor, 3/day per email, 60/hour site-wide; tracking 10 per 10 minutes; admin actions 120/minute. Fails closed. Bot trap on the form. |
| Tracking-code guessing | 80-bit random codes, stored only as a keyed hash, rate-limited. |
| Fake payment notifications | Stripe signatures verified (HMAC, 5-minute replay window); PayPal events verified with PayPal's API; each event is recorded once. |
| MITM | HTTPS everywhere; `upgrade-insecure-requests`; the browser may contact only this site and your Supabase project. |
| Clickjacking | Pages refuse to render inside a frame. |
| Card theft | Cards are entered only on Stripe/PayPal. |
| Supply chain | No CDNs or third-party scripts. One vendored library (`assets/js/vendor/supabase.js`, the official client, used only on the admin page). Fonts self-hosted. |
| Secrets exposure | All secrets live in Supabase's secret store. The repository contains only the public key. `tools/configure.py` refuses secret keys. |
| DDoS | Static files on GitHub's CDN; Supabase in front of the API. For more, put Cloudflare in front of the site. |

**Your checklist**

- [ ] Two-factor on GitHub, Supabase, Stripe, PayPal, Resend, the domain registrar and the mailbox.
- [ ] Never commit the Supabase `service_role` key, database password, or any Stripe/PayPal/Resend secret.
- [ ] Keep sign-ups disabled in Supabase Auth; keep exactly the admins you intend in `public.admins`.
- [ ] Protect the `main` branch on GitHub: whoever can push can change the site's code.
- [ ] Review the Supabase dashboard's Security Advisor after setup.
- [ ] Rotate `STRIPE_WEBHOOK_SECRET`, PayPal and Resend keys if you ever suspect a leak.
- [ ] Publish real policies: you now store customer names, emails and addresses.

**Known limits**

- GitHub Pages cannot send security headers, so the policy is a `<meta>` tag
  (no HSTS header, frame blocking done in script). `_headers` holds the full
  set for Cloudflare Pages/Netlify if you move hosts.
- An attacker who takes over your GitHub account could alter the admin page's
  code. GitHub two-factor and branch protection are what prevent that.
- Rate limits are per network address; a distributed attacker is slowed, not
  stopped. Add Cloudflare Turnstile to the commission form if spam appears.
- Check your Supabase plan's limits and backup policy; free-tier projects can
  be paused when idle.
- Sales tax and legal terms are not handled here; check with an accountant.

## Fonts and licences

Cormorant Garamond and Nunito (SIL Open Font License, `assets/fonts/`).
supabase-js (MIT, `assets/js/vendor/`).
