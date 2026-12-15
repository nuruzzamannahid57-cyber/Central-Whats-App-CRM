# Central WhatsApp CRM

A production-ready **WhatsApp Business shared-inbox CRM**: one WhatsApp Business number
served by **40 team members** across 3 teams, with strict role-based visibility, an
auto-routing shared inbox, and a **15/30-minute SLA escalation engine**
(L1 → team Admin, L2 → Super Admin).

> 📖 Detailed design: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) ·
> QA script: [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md)
>
> ☁️ **Live:** <https://central-whatsapp-crm.vercel.app> · database: Supabase · platform: Vercel (see §4)

---

## Features at a glance

| Area | What you get |
|---|---|
| **Roles** | Member (own chats + claim queue), Admin (one team), Super Admin (everything). Enforced in **SQL queries**, not the UI. |
| **Shared inbox** | Three-pane layout (list · chat · customer), filters by status / member / tag / SLA / search, unread counters, mobile-responsive. |
| **Routing** | Round-robin, least-busy or manual claim from an **Unassigned** queue — plus **sticky assignment** (returning customers always reach the same member). |
| **Messaging** | Text, images, documents, voice notes, internal notes (never sent to the customer), quick-reply **templates**, 24-hour window enforcement, delivered/read ticks, typing presence. |
| **SLA engine** | 15-min L1 (notifies Admin) → 30-min L2 (notifies Super Admin). Any reply/reassign stops the clock; new customer messages restart it; configurable timers, business hours & holidays; full escalation log with live countdowns. |
| **Notifications** | In-app bell + Socket.IO real-time, browser push (VAPID), optional email / Telegram / WhatsApp alerts. |
| **Analytics** | First response time, average resolution time, SLA compliance %, messages per member, per-day charts. |
| **Security** | JWT + rotating refresh tokens (reuse detection), bcrypt, webhook HMAC verification, idempotent ingestion, rate limits, zod validation, audit log of every view/reply/reassign. |
| **Ops** | SQL migrations, seed script (1 super admin · 3 admins · 40 members · demo chats), Docker Compose for local infra, production deploy on **Vercel + Supabase** with a post-deploy smoke workflow. |

---

## Repository layout

```
├── api/[...path].js   Vercel catch-all: invokes the Express app directly
├── vercel.json        function limits · SPA rewrite · security headers · cron
├── server/            Express API + Socket.IO + BullMQ worker (Node 20+, ESM)
│   ├── migrations/    SQL schema (tracked in schema_migrations)
│   ├── seed/          Demo data seeder
│   ├── src/
│   │   ├── index.js   API entry (web service; also loaded by api/[...path].js)
│   │   ├── worker.js  SLA worker entry (traditional deployments)
│   │   ├── services/  visibility · sla · inbound · routing · whatsapp · …
│   │   ├── routes/    REST endpoints under /api
│   │   └── queues/    BullMQ (prod) / memory (dev) delayed-job drivers
│   └── tests/         vitest unit + full integration suite (embedded Postgres)
├── client/            React 19 + Vite + Tailwind 4 SPA
├── docs/              Architecture & test plan
├── .github/workflows/ smoke.yml — post-deploy live checks
├── docker-compose.yml Local PostgreSQL + Redis
└── .env.example       All configuration
```

---

## 1. Local development setup

### Prerequisites

- **Node.js ≥ 20** (tested on 22)
- **PostgreSQL 15+** and **Redis 7** — via Docker Compose (easiest) or any managed/local instances

### Steps

```bash
# 1. install dependencies (npm workspaces: server + client)
npm install

# 2. configure
cp .env.example .env
#    → edit DATABASE_URL / REDIS_URL if yours differ from the defaults
#    → generate secrets:
#        node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # JWT_SECRET
#        node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # JWT_REFRESH_SECRET
#        node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # ENCRYPTION_KEY

# 3. start infrastructure
docker compose up -d          # postgres :5432, redis :6379

# 4. create schema + demo data
npm run migrate
npm run seed                  # prints demo logins

# 5. run everything (API :4000, worker, web :5173)
npm run dev
```

Open **http://localhost:5173** and sign in with a seeded account:

| Role | Email | Password (default) |
|---|---|---|
| Super Admin | `super@crm.test` | `SuperAdmin123!` |
| Admin (per team) | `admin1@crm.test` … `admin3@crm.test` | `Admin123!` |
| Member | `member01@crm.test` … `member40@crm.test` | `Member123!` |

> Passwords are overridable via `SEED_SUPER_ADMIN_PASSWORD`, `SEED_ADMIN_PASSWORD`,
> `SEED_MEMBER_PASSWORD` before running the seed.

### Useful scripts

```bash
npm run migrate          # apply SQL migrations
npm run seed             # idempotent demo data (npm run seed -- --force to reset chats)
npm test                 # 67 tests: unit + integration (SLA flow, webhook, visibility)
npm run build            # production build of the SPA
npm run start            # API only (production)
npm run start:worker     # SLA worker only (production)
```

> **No Redis at all?** Set `QUEUE_DRIVER=memory` — SLA timers run in-process (dev/test
> only). Traditional production servers use `QUEUE_DRIVER=bullmq` + `REDIS_URL`;
> **Vercel uses `QUEUE_DRIVER=cron`** (persisted timers + request-driven ticking,
> see §4.3).

---

## 2. Connecting the WhatsApp Business number (Meta)

### 2.1 Create the Meta app

1. Go to <https://developers.facebook.com/apps> → **Create App** → type **Business**.
2. In the app dashboard → **Add products** → add **WhatsApp**.
3. Open **WhatsApp → API Setup** and you get a *test* phone number — good for development.

### 2.2 Collect the credentials

| Value | Where to find it | `.env` variable |
|---|---|---|
| Phone number ID | WhatsApp → API Setup → *From* | `WA_PHONE_NUMBER_ID` |
| Permanent token | App → System Users → generate token with *whatsapp_business_messaging* (production) — the temporary token in API Setup works for dev | `WA_TOKEN` |
| App secret | App settings → Basic → **App Secret** | `WA_APP_SECRET` |
| Verify token | Invent any random string, e.g. `openssl rand -hex 16` | `WA_VERIFY_TOKEN` |

> Never commit these — they live only in `.env` / Vercel environment variables.

### 2.3 Configure the webhook

Your API must be publicly reachable first (local dev → use a tunnel such as
`ngrok http 4000`, or deploy to Vercel now and come back).

1. **WhatsApp → Configuration → Webhook → Edit callback URL**
   - Callback URL: `https://<your-api-host>/api/webhook`
   - Verify token: the same value you put in `WA_VERIFY_TOKEN`
   - Meta sends `GET /api/webhook?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…`
     — the app echoes the challenge back automatically.
2. **Subscribe to events**: `messages` (inbound) and `message_template_status_update`.
3. Click **Verify and save**, then **Manage** → subscribe `messages`.
4. Set **App secret** in `WA_APP_SECRET` — the API now rejects any delivery whose
   `X-Hub-Signature-256` HMAC does not match (401).

### 2.4 Send a test message

From the test number's API Setup panel send a message to your connected number, or POST a
signed payload yourself:

```bash
BODY='{"object":"whatsapp_business_account","entry":[{"changes":[{"value":{
  "metadata":{"phone_number_id":"<ID>"},
  "contacts":[{"wa_id":"8801711000000","profile":{"name":"Test"}}],
  "messages":[{"id":"wamid.TEST1","from":"8801711000000","timestamp":"1700000000",
               "type":"text","text":{"body":"Hello"}}]},"field":"messages"}]}]}'
SIG="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$APP_SECRET" | awk '{print $NF}')"
curl -X POST https://<your-api-host>/api/webhook \
  -H 'Content-Type: application/json' -H "x-hub-signature-256: $SIG" -d "$BODY"
```

The chat appears in the shared inbox **within a second** (Socket.IO push), the SLA timer
starts, and duplicate deliveries of the same `wamid` are ignored.

### 2.5 Message templates (outside the 24h window)

Customers can be messaged freely for **24 hours** after their last inbound message.
Beyond that, replies must use an **approved template**:

1. Meta → WhatsApp Manager → **Message templates** → create (e.g. `sla_alert`, `order_confirmation`).
2. Get it approved.
3. Register the same name/language in **Settings → Templates** in the CRM — the composer
   then offers it, and the API blocks free text with `428 WINDOW_CLOSED`.

For SLA alerts to a WhatsApp number set `ALERT_PHONE_NUMBER` and approve a template
named `sla_alert` with two text parameters.

---

## 3. SLA escalation engine

| Setting (Settings → SLA & routing) | Default | Meaning |
|---|---|---|
| `sla_l1_minutes` | **15** | Customer waiting with no reply → notify the team **Admin**, mark `SLA Breached – L1` |
| `sla_l2_minutes` | **30** | Admin doesn't reply/reassign in time → notify all **Super Admins**, mark `SLA Breached – L2` (counted from the L1 notification) |
| Business hours | off | When on, timers only elapse inside the window (holidays excluded) |
| Routing mode | round-robin | `round_robin` · `least_busy` · `manual` (claim queue) |

Rules implemented in `server/src/services/sla.js`:

- Any **reply** (member/admin/super) or **reassignment** or **resolve** stops the clock
  and closes pending escalations (`replied` / `reassigned` / `resolved`).
- A **new customer message restarts L1** — unless an escalation is already in flight
  (once L1 has fired, the L1→L2 countdown continues; a new message doesn't un-breach it).
- Every fire/act is written to `escalations` (who, when, which chat) for reporting.
- Jobs are BullMQ delayed jobs with DB-state re-checks → safe against races/restarts.

---

## 4. Deploying (Supabase + Vercel)

Production of this repository runs on two managed services:

| Piece | Service |
|---|---|
| Database | **Supabase** (Postgres 17; the serverless runtime connects through the **transaction pooler**) |
| API + SPA | **Vercel** — one project serving `client/dist` statically plus a single catch-all `/api/*` function |
| Scheduled work | Vercel Cron (daily SLA sweep) + **request-driven** SLA ticking (§4.3) |

Live deployment: **<https://central-whatsapp-crm.vercel.app>** (seeded demo accounts, §1).

### 4.1 Supabase (database)

1. Create a project; pick the same region as your Vercel region
   (this repo: Supabase `ap-southeast-1` ↔ Vercel `sin1`).
2. **Schema:** run `server/migrations/001_init.sql` then `002_serverless.sql`
   (SQL editor, or `DATABASE_URL=<direct> npm run migrate`).
3. **Seed:** `npm run seed` against the direct connection
   (`postgresql://postgres:<password>@db.<REF>.supabase.co:5432/postgres`).
4. **Connection string:** Dashboard → *Connect* → **Transaction pooler**:

   ```
   postgresql://postgres.<REF>:<password>@aws-<N>-<region>.pooler.supabase.com:6543/postgres?sslmode=require
   ```

   ⚠️ **Copy the host verbatim — never compose it.** The `aws-<N>-` prefix is a
   cluster index, not derivable from the region; a wrong index fails with
   `FATAL: (ENOTFOUND) tenant/user postgres.<REF> not found`. This project lives on
   **`aws-1-ap-southeast-1`** (diagnose anytime with `GET /api/healthz?probe=1`).

### 4.2 Vercel (platform)

1. Import the repository — Hobby is enough. Project settings (already encoded in
   `vercel.json`, so import them automatically): framework **Vite**,
   install `npm ci --include=dev` (⚠️ `NODE_ENV=production` would otherwise omit
   `vite` from the install), build `npm run build`, output `client/dist`.
2. Set the environment variables (Project → Settings → Environment Variables):

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | Supabase **transaction pooler** string (§4.1) |
   | `PG_POOL_MAX` | `10` |
   | `JWT_SECRET` / `JWT_REFRESH_SECRET` | 32+ random bytes each |
   | `ENCRYPTION_KEY` | 32 random bytes (hex) |
   | `CRON_SECRET` | random string — guards `/api/internal/sla-tick` |
   | `NODE_ENV` | `production` |
   | `QUEUE_DRIVER` | `cron` (no Redis/BullMQ on Vercel) |
   | `NODEJS_HELPERS` | `0` — **critical**: disables Vercel's `req.body` helper so Express parses request bodies itself and the webhook HMAC sees the raw bytes |
   | `WA_VERIFY_TOKEN` | Meta handshake token |
   | `WA_SEND_DELAY_MS` | `0` (or a small value to pace outbound sends) |
   | `BASE_URL` / `CORS_ORIGIN` | `https://<project>.vercel.app` |
   | `WA_TOKEN` / `WA_PHONE_NUMBER_ID` / `WA_APP_SECRET` | Meta Cloud API credentials (send + HMAC) |

3. Deploy: push to the production branch, or *Deployments → Create* from any branch.

### 4.3 How serverless changes the architecture

- **No long-running worker.** SLA timers are persisted with a `remaining_ms`
  deadline, so they survive instance restarts. Due timers fire *request-driven* —
  every `/api/events/delta` poll and inbound webhook piggybacks `maybeFireDue()` —
  plus a **daily** Vercel Cron sweep of `/api/internal/sla-tick`
  (`0 9 * * *`, Bearer `CRON_SECRET`). Hobby plans only allow one cron run per day;
  the request-driven path is what keeps 15/30-minute escalations live.
- **No Socket.IO affinity.** The client automatically falls back to 4-second polling
  of `/api/events/delta` when the websocket can't stay connected.
- **Media in Postgres** (`MEDIA_BACKEND=db`, the default when `VERCEL` is set).
  Hobby request bodies cap at ≈4.5 MB — oversized uploads return 413.
- **Pooler TLS:** Supabase's pooler presents a self-signed chain, so
  `server/src/db.js` maps `sslmode=require` to encrypted-without-CA-verification
  (see the comment there). Traffic stays encrypted end to end.
- **Cron + queue:** `QUEUE_DRIVER=cron` keeps queues lazy — no Redis connection is
  opened at boot.

### 4.4 Smoke test & health checks

```bash
gh workflow run smoke.yml      # live: healthz → login → authenticated inbox read

curl https://<project>.vercel.app/api/healthz
# {"ok":true,"db":"ok","queue":"cron",…}
curl "https://<project>.vercel.app/api/webhook?hub.mode=subscribe&hub.verify_token=<token>&hub.challenge=123"
# echoes 123  → the Meta handshake will succeed
```

`GET /api/healthz?probe=1` additionally tries every candidate Supabase endpoint
(aws-0/aws-1 × transaction/session + direct) and reports which ones accept
connections — the fastest way to debug a pooler host/username mismatch.

### 4.5 Point Meta at production

WhatsApp → Configuration → Webhook:

- **Callback URL:** `https://<project>.vercel.app/api/webhook`
- **Verify token:** the same value as `WA_VERIFY_TOKEN`
- Subscribe to events: `messages` and `message_template_status_update`, set the
  **App Secret** (`WA_APP_SECRET`) so deliveries are HMAC-checked.

---

## 5. Security & non-functional notes

- **Webhook**: HMAC-SHA256 verification (`X-Hub-Signature-256`) + idempotency
  (`webhook_events.event_key` + `messages.wamid` unique) → no duplicate messages ever.
- **Auth**: 15-minute access JWT + 7-day refresh tokens, rotated on every use; reuse of a
  revoked token revokes the whole family; bcrypt cost 10.
- **Visibility**: one function (`services/visibility.js`) appends the role predicate to
  every query; foreign rows 404 (existence hidden).
- **Rate limits**: 300 req/15 min/IP global · 10/15 min/IP auth · 60/min/user sends.
- **Validation**: zod schemas on every body/query; parameterized SQL everywhere.
- **Audit**: `view_conversation`, `send_message`, `create_note`, `claim`, `reassign`,
  `status_change`, `settings_update`, `login`, … (user, entity, IP, timestamp) —
  browsable in Settings → Audit log.
- **Secrets**: environment only; tokens never leave the server (Settings shows masks).

---

## 6. Testing

```bash
npm test
```

- `tests/businessHours.test.js` — pause math across nights/weekends/holidays
- `tests/sql.test.js` — query builder placeholders
- `tests/visibility.test.js` — role predicates row-by-row
- `tests/signature.test.js` — webhook HMAC accept/reject
- `tests/integration.test.js` — **full stack on embedded Postgres**: login/refresh
  rotation, signed webhook → inbox, duplicate delivery dropped, claim flow, role-scoped
  lists, the complete SLA flow (member miss → L1 → admin miss → L2 → reply recovery),
  24-hour window, analytics, settings & audit permissions.

Post-deploy live checks: `gh workflow run smoke.yml` (healthz → login → inbox).

Manual QA script: [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md).

---

## 7. Environment variables reference

See [`.env.example`](.env.example) for the annotated list — highlights:

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | ✅ | PostgreSQL connection string (Supabase **transaction pooler** on Vercel) |
| `PG_POOL_MAX` | | Pool size (default 10 — right for serverless) |
| `REDIS_URL` | traditional prod ✅ | Redis (BullMQ + Socket.IO event bridge) — not needed on Vercel |
| `QUEUE_DRIVER` | | `bullmq` (traditional prod) · `memory` (dev/test) · `cron` (Vercel) |
| `CRON_SECRET` | Vercel ✅ | Bearer token for `/api/internal/sla-tick` |
| `NODEJS_HELPERS` | Vercel ✅ | Must be `0` — Express must own body parsing & raw webhook bytes |
| `JWT_SECRET` / `JWT_REFRESH_SECRET` | ✅ | Token signing (≥ 32 chars in prod) |
| `WA_PHONE_NUMBER_ID` / `WA_TOKEN` | for sending | Cloud API credentials |
| `WA_APP_SECRET` | prod ✅ | Webhook signature verification |
| `WA_VERIFY_TOKEN` | ✅ | Webhook handshake token |
| `MEDIA_DIR` | | Inbound media storage (mount a disk in prod) |
| `VAPID_*` / `SMTP_URL` / `TELEGRAM_BOT_TOKEN` / `ALERT_PHONE_NUMBER` | optional | Escalation channels |

---

## License

MIT — see repository owner for details.
