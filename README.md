# Formwell

[![CI](https://github.com/Arvind0099/formwell/actions/workflows/ci.yml/badge.svg)](https://github.com/Arvind0099/formwell/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

A form backend for static sites. Point any HTML form at one URL and every submission is stored,
checked for spam, emailed to you and, if you want, forwarded to your own server as a signed webhook.
There is no server to run: the whole thing is one Cloudflare Worker with a D1 database.

**Live demo:** https://formwell.arvind.eu.org

![Formwell landing page](docs/images/landing.png)

## What it does

```html
<form action="https://formwell.arvind.eu.org/f/your-form-id" method="POST">
  <input name="email" type="email" required>
  <textarea name="message"></textarea>
  <button>Send</button>
</form>
```

- **Inbox and spam folder** for every form, with search, bulk delete and CSV/JSON export.
- **Spam filtering in layers:** a honeypot field, per-IP and per-form rate limits, content rules,
  optional Cloudflare Turnstile, and optional classification with Workers AI.
- **Email alerts** for new submissions (Resend).
- **Signed webhooks** with retries, so your own backend can react to a submission.
- **REST API** with API keys for reading forms and submissions.
- **Plans and quotas** (free, pro, business) with Lemon Squeezy billing webhooks.
- **Accounts:** sign-up, email verification, password reset, sessions, audit log.

| Overview | Submissions |
|---|---|
| ![Dashboard overview](docs/images/dashboard.png) | ![Submissions inbox](docs/images/submissions.png) |

The screenshots show the real app running locally with a demo account and sample submissions.

## Architecture

```mermaid
flowchart LR
  Site["Any website<br/>HTML form"] -- "POST /f/:formId" --> Ingest
  Browser["Dashboard<br/>(static ES modules)"] -- "cookie session<br/>/api/*" --> Api
  Client["Your scripts"] -- "API key<br/>/api/v1/*" --> ApiV1
  LS["Lemon Squeezy"] -- "signed webhook" --> Billing

  subgraph Worker["Cloudflare Worker (Hono)"]
    Ingest["Ingest<br/>limits, parse, spam check"]
    Api["Dashboard API<br/>auth, forms, submissions"]
    ApiV1["REST API v1"]
    Billing["Billing webhook"]
  end

  Ingest --> D1[("D1<br/>SQLite")]
  Api --> D1
  ApiV1 --> D1
  Billing --> D1
  Ingest -. "optional" .-> AI["Workers AI<br/>spam verdict"]
  Ingest -. "optional" .-> TS["Turnstile"]
  Ingest --> Mail["Resend<br/>email alert"]
  Ingest --> Hook["Your webhook URL<br/>HMAC-signed"]
```

A submission goes through these steps, in this order, so the cheap checks run first:

1. Look up the form. Refuse if it is disabled, or if the request comes from a site that is not on
   the form's allowed-domains list.
2. Rate limits: one bucket per visitor IP and one per form, so a single flooding IP cannot use up
   the form's allowance.
3. Monthly quota for the owner's plan.
4. Parse the body with a size cap that holds even when the client sends no `Content-Length`.
5. Honeypot. A bot that fills it gets a normal "thank you" and nothing is stored.
6. Turnstile, if the form has a secret configured.
7. Spam verdict: rules first, then Workers AI on plans that include it.
8. Store, then send the email alert and the webhook.

## Security notes

These are the decisions I would point a reviewer at first.

| Area | What the code does | Where |
|---|---|---|
| Passwords | PBKDF2-SHA256, 100,000 iterations (the Workers limit), 16-byte random salt per user, constant-time comparison | `src/lib/crypto.ts` |
| Account enumeration | Login for an unknown email still verifies against a decoy hash, so response time does not reveal which accounts exist | `src/routes/auth.ts` |
| Sessions | Random 32-byte token in a `__Host-` cookie (`HttpOnly`, `Secure`, `SameSite=Lax`). Only the SHA-256 of the token is stored | `src/middleware/auth.ts`, `src/db/sessions.ts` |
| API keys | Only the hash and a short prefix are stored | `src/db/apiKeys.ts` |
| CSRF | Unsafe methods must come from the app's own origin and must be `application/json`, on top of `SameSite` cookies. Bearer-key requests skip this because an API key is not an ambient credential | `src/middleware/security.ts` |
| Response headers | `default-src 'none'` CSP on everything the Worker generates, HSTS, `nosniff`, `X-Frame-Options: DENY`, `no-store` on the API | `src/middleware/security.ts`, `public/_headers` |
| Visitor privacy | Raw IP addresses are not stored. A salted hash is kept for rate limiting | `src/routes/ingest.ts` |
| Webhooks out | Stripe-style signature `t=<unix>,v1=<hmac-sha256 of "t.body">`, 3 attempts with backoff, 8 s timeout, redirects not followed | `src/lib/webhook.ts` |
| Webhook targets | Must be an HTTPS URL with a public hostname. `localhost`, `.local`, `.internal`, IP literals and URLs with embedded credentials are refused, including the trailing-dot form of a host | `src/lib/validate.ts` |
| Billing webhook | HMAC signature checked in constant time, stale events ignored, a subscription is matched by email only when that email is verified | `src/routes/billing.ts` |
| Input handling | Fields are collected into a null-prototype object, so names like `__proto__` are stored as plain data. Request bodies are validated with zod | `src/lib/parseSubmission.ts` |

`test/hardening.test.ts` holds regression tests for the edge cases in these areas: a flooding IP,
oversized bodies, prototype-looking field names, local webhook hosts, and replayed or mismatched
billing events.

### Verifying a webhook

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody, header, secret, toleranceSeconds = 300) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((part) => part.split('=')));
  if (Math.abs(Date.now() / 1000 - Number(t)) > toleranceSeconds) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return expected.length === v1.length && timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
```

The signature arrives in the `X-Formwell-Signature` header.

## Tech stack

| Layer | Choice |
|---|---|
| Runtime | Cloudflare Workers, TypeScript |
| Router | Hono |
| Database | D1 (SQLite), plain SQL migrations |
| Validation | zod |
| Spam model | Workers AI, `@cf/meta/llama-3.1-8b-instruct-fast` |
| Dashboard | Plain ES modules, no build step |
| Tests | Vitest inside the Workers runtime |

## Run it locally

Requires Node 20 or newer.

```bash
npm install
cp .dev.vars.example .dev.vars   # then fill in what you need
npm run db:migrate:local         # create the local D1 database
npm run dev                      # http://localhost:8787
```

```bash
npm test          # 81 tests, run inside the Workers runtime
npm run typecheck
```

Email, billing and Turnstile are all optional. With none of them configured the app still accepts
and stores submissions.

## Deploy

1. Create the database with `npx wrangler d1 create formwell`, and put the returned id in
   `wrangler.jsonc` in place of `<your-d1-database-id>`.
2. `npm run db:migrate:remote`
3. Set the secrets you need (table below) with `npx wrangler secret put NAME`.
4. `npm run deploy`

| Name | Kind | Purpose |
|---|---|---|
| `IP_SALT` | secret | Salt for hashing visitor IPs. Set it in production: without it a public default is used and the hashes are easy to reverse. |
| `RESEND_API_KEY` | secret | Sends alert and account emails. Email is off unless this and `EMAIL_FROM` are both set. |
| `EMAIL_FROM` | var | Sender, for example `Formwell <hello@yourdomain.com>` |
| `APP_URL` | var | Public origin used in emails and links |
| `LEMONSQUEEZY_WEBHOOK_SECRET` | secret | Verifies billing webhooks at `/webhooks/lemonsqueezy` |
| `LS_CHECKOUT_PRO`, `LS_CHECKOUT_BUSINESS` | var | Checkout links for the upgrade buttons |
| `LS_VARIANT_PRO`, `LS_VARIANT_BUSINESS` | var | Variant ids that map subscriptions to plans |

When the public URL changes, update `siteUrl` in `site/site.config.json` and redeploy so canonical
links, the sitemap and the social card point at the right domain.

## REST API

Send the key as `Authorization: Bearer <key>`. API access is part of the business plan.

| Method | Path | Returns |
|---|---|---|
| `GET` | `/api/v1/forms` | Your forms |
| `GET` | `/api/v1/forms/:formId/submissions` | Submissions for one form, a page at a time with a `nextCursor` |

Request and response examples are on the [docs page](https://formwell.arvind.eu.org/docs).

## Project layout

| Path | What it is |
|---|---|
| `src/routes/` | HTTP handlers: auth, forms, submissions, ingest (`/f/:id`), billing webhook, REST API |
| `src/lib/` | Crypto, spam checks, rate limiting, webhook delivery, validation, CSV export |
| `src/db/` | One module per table; all SQL lives here |
| `src/middleware/` | Session and API-key auth, CSRF guard, security headers |
| `migrations/` | D1 schema |
| `test/` | Vitest suite |
| `site/pages/` | Source for the marketing pages and guides |
| `scripts/build-site.mjs` | Builds `site/pages` into `public/` with meta tags, JSON-LD, sitemap and robots |
| `public/app/` | The dashboard |

The `.html` pages in `public/` are generated by `npm run build:site`. Edit `site/pages/` instead.

## Limits worth knowing

- Daily clean-up (expired sessions, rate-limit rows, retention) runs on the first request of each
  UTC day instead of on a cron, so it fits the free Workers plan. A cron trigger can replace it.
- Rate limits are counters in D1. That is fine at this scale but adds a write to every submission.
- The webhook target check works on the hostname. It does not resolve DNS, so it relies on the
  Workers runtime being unable to reach private networks.
- File uploads are not supported.

## License

Copyright © 2026 Prashant Singh.

Released under the [GNU Affero General Public License v3.0](LICENSE). You can read, run and modify
the code. If you run a modified version as a service for other people, you must publish your changes
under the same licence.
