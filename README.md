# Central WhatsApp CRM

A production-ready **WhatsApp Business shared-inbox CRM**: one WhatsApp Business number
served by **40 team members** across 3 teams, with strict role-based visibility, an
auto-routing shared inbox, and a **15/30-minute SLA escalation engine**
(L1 → team Admin, L2 → Super Admin).

> 📖 Detailed design: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) ·
> QA script: [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md)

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
| **Ops** | SQL migrations, seed script (1 super admin · 3 admins · 40 members · demo chats), Render-ready web + worker split, Docker Compose for local infra. |

---

## Repository layout

```
├── server/            Express API + Socket.IO + BullMQ worker (Node 20+, ESM)
│   ├── migrations/    SQL schema (tracked in schema_migrations)
│   ├── seed/          Demo data seeder
│   ├── src/
│   │   ├── index.js   API entry (web service)
│   │   ├── worker.js  SLA worker entry (worker service)
│   │   ├── services/  visibility · sla · inbound · routing · whatsapp · …
│   │   ├── routes/    REST endpoints under /api
│   │   └── queues/    BullMQ (prod) / memory (dev) delayed-job drivers
│   └── tests/         vitest unit + full integration suite (embedded Postgres)
├── client/            React 19 + Vite + Tailwind 4 SPA
├── docs/              Architecture & test plan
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
npm test                 # 63 tests: unit + integration (SLA flow, webhook, visibility)
npm run build            # production build of the SPA
npm run start            # API only (production)
npm run start:worker     # SLA worker only (production)
```

> **No Redis at all?** Set `QUEUE_DRIVER=memory` — SLA timers run in-process (dev/test
> only). Production always uses `QUEUE_DRIVER=bullmq` + `REDIS_URL`.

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

> Never commit these — they live only in `.env` / Render environment variables.

### 2.3 Configure the webhook

Your API must be publicly reachable first (local dev → use a tunnel such as
`ngrok http 4000`, or deploy to Render now and come back).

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

## 4. Deploying to Render

You will create **four** resources (Blueprint or manual):

### 4.1 PostgreSQL & Redis

- **New → PostgreSQL** — copy the external `DATABASE_URL` (SSL is on; the app handles it).
- **New → Redis** — copy `REDIS_URL`.

### 4.2 Web service (API + Socket.IO)

| Field | Value |
|---|---|
| Root directory | `server` |
| Runtime | Node |
| Build command | `npm ci` |
| Start command | `npm run migrate && npm start` |
| Instance type | Starter+ (Socket.IO needs a persistent instance) |

Environment variables:

```
NODE_ENV=production
PORT=10000                     # Render assigns it; read from env (default 4000 works if you set PORT)
DATABASE_URL=...               # from the Render Postgres
REDIS_URL=...                  # from the Render Redis
QUEUE_DRIVER=bullmq
JWT_SECRET=...                 # 32+ random bytes
JWT_REFRESH_SECRET=...         # 32+ random bytes
ENCRYPTION_KEY=...             # 32 random bytes (hex)
BASE_URL=https://<your-web-service>.onrender.com
CLIENT_ORIGIN=https://<your-web-app>.onrender.com
WA_PHONE_NUMBER_ID=...
WA_TOKEN=...
WA_APP_SECRET=...
WA_VERIFY_TOKEN=...
MEDIA_DIR=/data/media          # attach a Render Disk to /data for media persistence
# optional: VAPID_*, SMTP_URL, TELEGRAM_BOT_TOKEN, ALERT_PHONE_NUMBER
```

### 4.3 Worker service (SLA engine)

| Field | Value |
|---|---|
| Root directory | `server` |
| Build command | `npm ci` |
| Start command | `npm run start:worker` |

Same environment variables as the web service (except `PORT`).

### 4.4 Web app

| Field | Value |
|---|---|
| Root directory | `client` |
| Runtime | Static site (or Node with `npm run build && npx vite preview --host`) |
| Build command | `npm ci && npm run build` |
| Publish directory | `dist` |

Set `VITE`-side nothing — the SPA talks to the API with **relative URLs**. Expose the API
to the browser either by (a) putting the static site behind a proxy that forwards `/api`
and `/socket.io` to the web service, or (b) serving the SPA from the Node web service
(`npm run build && npx serve dist` style) — the simplest is one Node service for both:

```bash
# single-service variant (web root = repo root)
npm ci && npm run build && npm run migrate && npm start -w server
# and serve client/dist statically from the API (add: app.use(express.static('../client/dist')))
```

### 4.5 Point Meta at production

Update the webhook callback URL to `https://<web-service>/api/webhook` and re-verify.

### 4.6 Health checks

- API: `GET /healthz` → `{ ok: true }`
- Worker: logs `SLA worker started (bullmq)` on boot.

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

Manual QA script: [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md).

---

## 7. Environment variables reference

See [`.env.example`](.env.example) for the annotated list — highlights:

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | ✅ | PostgreSQL connection string |
| `REDIS_URL` | prod ✅ | Redis (BullMQ + Socket.IO event bridge) |
| `QUEUE_DRIVER` | | `bullmq` (default with Redis) or `memory` |
| `JWT_SECRET` / `JWT_REFRESH_SECRET` | ✅ | Token signing (≥ 32 chars in prod) |
| `WA_PHONE_NUMBER_ID` / `WA_TOKEN` | for sending | Cloud API credentials |
| `WA_APP_SECRET` | prod ✅ | Webhook signature verification |
| `WA_VERIFY_TOKEN` | ✅ | Webhook handshake token |
| `MEDIA_DIR` | | Inbound media storage (mount a disk in prod) |
| `VAPID_*` / `SMTP_URL` / `TELEGRAM_BOT_TOKEN` / `ALERT_PHONE_NUMBER` | optional | Escalation channels |

---

## License

MIT — see repository owner for details.
