# Architecture — Central WhatsApp CRM

A single WhatsApp Business number shared by up to **40 team members** across **3 teams**,
with strict role-based visibility, shared inbox, auto-routing, and a **15/30-minute SLA
escalation engine** (L1 → Admin, L2 → Super Admin).

## 1. High-level diagram

```
                     ┌──────────────────────────────────────────────────────────┐
                     │                     Meta WhatsApp                        │
                     │  Cloud API (graph.facebook.com)                          │
                     └───────▲──────────────────────────────┬───────────────────┘
                             │ send (HTTP)                  │ webhook (POST)
                             │                              ▼
┌──────────────┐   REST  ┌───┴──────────────────────────────────────────┐
│  React SPA   │◄───────►│  Express API  (server/src/index.js)         │
│  (Vite + TW) │  WS     │  ├─ auth (JWT + refresh rotation, bcrypt)   │
│  Socket.IO ──┼────────►│  ├─ role-scoped queries (visibility layer)   │
└──────────────┘         │  ├─ /api/webhook  (signature + idempotent)  │
                         │  ├─ send pipeline (24h window / templates)  │
                         │  ├─ analytics, settings, notifications      │
                         │  └─ Socket.IO  ── redis pub/sub bridge ──┐  │
                         └──────────┬───────────────────────────────│──┘
                                    │ SQL                           │ events
                                    ▼                               ▼
                             ┌────────────┐                  ┌────────────┐
                             │ PostgreSQL │                  │   Redis    │
                             │ ( Render ) │                  │ ( Render ) │
                             └────────────┘                  └─────┬──────┘
                                   ▲                               │ delayed jobs
                                   │ SQL                           ▼
                         ┌─────────┴────────────────────────────────────────┐
                         │  Worker (server/src/worker.js)                   │
                         │  BullMQ consumer: SLA timers → L1/L2 escalation  │
                         │  → notifications (in-app/push/email/tg/wa)       │
                         └──────────────────────────────────────────────────┘
```

**Three deployables on Render** (per spec): `web` (Express + Socket.IO), `worker`
(BullMQ consumer), plus managed **PostgreSQL** and **Redis**.

## 2. Folder structure

```
Central-Whats-App-CRM/
├── README.md                  # Step-by-step: Meta app, number, webhook, Render deploy
├── .env.example               # All env vars (server + client + seed)
├── docker-compose.yml         # Local Postgres + Redis
├── package.json               # npm workspaces: server, client + dev scripts
├── docs/
│   ├── ARCHITECTURE.md        # This file
│   └── TEST_PLAN.md           # SLA flow test plan (member miss → admin miss → super admin)
├── server/
│   ├── package.json
│   ├── migrations/            # 001_init.sql … (tracked by schema_migrations)
│   ├── seed/seed.js           # 1 super admin, 3 admins, 40 members, demo data
│   ├── src/
│   │   ├── index.js           # API entry: Express + Socket.IO + redis event bridge
│   │   ├── worker.js          # Worker entry: BullMQ SLA consumer
│   │   ├── config.js          # env loading + validation
│   │   ├── db.js              # pg Pool, query helper, tx helper
│   │   ├── migrate.js         # migration runner (node src/migrate.js up)
│   │   ├── middleware/
│   │   │   ├── auth.js        # requireAuth / requireRole (backend-enforced visibility)
│   │   │   ├── errors.js      # 404 + error handler, zod validation error mapping
│   │   │   ├── rateLimit.js   # global / auth / send limiters
│   │   │   └── validate.js    # zod body/query validator factory
│   │   ├── utils/
│   │   │   ├── sql.js         # query builder with sequential $n placeholders
│   │   │   ├── logger.js      # pino
│   │   │   ├── audit.js       # audit_logs writer (viewed / replied / reassigned …)
│   │   │   ├── crypto.js      # AES-256-GCM settings encryption (optional secrets)
│   │   │   └── businessHours.js # open-window math for SLA pause (holidays, tz)
│   │   ├── services/
│   │   │   ├── visibility.js  # ★ role → SQL scope for every query (member/admin/super)
│   │   │   ├── authService.js # login, refresh rotation w/ reuse detection, bcrypt
│   │   │   ├── whatsapp.js    # Cloud API client, HMAC webhook signature verify
│   │   │   ├── inbound.js     # idempotent ingestion, conversation upsert, reopen
│   │   │   ├── routing.js     # round-robin | least-busy | manual claim + sticky
│   │   │   ├── sla.js         # ★ timer start/cancel, L1/L2 escalation state machine
│   │   │   ├── notifications.js # notification rows + socket/push/email/telegram/WA
│   │   │   └── analytics.js   # FRT, resolution, SLA %, per-member/per-day queries
│   │   ├── queues/
│   │   │   ├── index.js       # queue driver: bullmq (prod) | memory (dev/test)
│   │   │   └── slaHandler.js  # job handler shared by worker & in-process mode
│   │   ├── sockets/index.js   # JWT handshake auth, rooms, redis event bridge
│   │   └── routes/            # auth, conversations, messages, webhook, escalations,
│   │                          # analytics, notifications, users, teams, settings,
│   │                          # templates, tags, customers, audit
│   └── tests/                 # vitest: SLA engine, business hours, visibility,
│                              # webhook signature, routing
└── client/
    ├── package.json
    ├── vite.config.js         # Tailwind v4 plugin + /api, /socket.io proxy
    ├── index.html
    └── src/
        ├── main.jsx, App.jsx  # router + role-aware route guards
        ├── api.js             # fetch wrapper w/ automatic refresh-token rotation
        ├── socket.js          # Socket.IO client + reconnect
        ├── auth.jsx           # AuthContext
        ├── ui.jsx             # Button/Badge/Modal/Spinner/Toast primitives
        ├── layout.jsx         # role-aware sidebar, topbar, notification bell
        ├── inbox/             # ConversationList, ChatWindow, CustomerPanel (3-pane)
        └── pages/
            ├── Login.jsx
            ├── Inbox.jsx          # 3-pane, filters: status/member/tag/SLA
            ├── Escalations.jsx    # live L1/L2 list + countdown
            ├── Team.jsx           # admin: per-member load / FRT / breaches
            ├── Global.jsx         # super admin: 40 members + per-member inbox viewer
            ├── Analytics.jsx      # charts (recharts)
            └── Settings.jsx       # users/teams/SLA/routing/WA credentials/templates
```

## 3. Data model (PostgreSQL)

Minimum tables from the spec, plus a few supporting ones:

| Table | Purpose |
|---|---|
| `users` | `role ∈ {super_admin, admin, member}`, `team_id` (admin/member) |
| `teams` | one team per admin; `round_robin_cursor` for routing |
| `refresh_tokens` | hashed refresh tokens, rotation + reuse detection |
| `customers` | keyed by WhatsApp `wa_id`, profile + chat history anchor |
| `conversations` | status `unassigned/open/pending/resolved`, `sla_status`, assignee, unread |
| `messages` | `direction`, `kind` (text/image/document/audio/template/note/system), **`wamid UNIQUE`** → idempotency, `status` pending→sent→delivered→read |
| `assignments` | every assignment/reassignment with source (sticky/round_robin/…) |
| `sla_timers` | one **active** timer per conversation (partial unique index), level 1/2, `deadline_at`, BullMQ `job_id` |
| `escalations` | immutable log: who was notified, when, outcome (`pending/replied/reassigned/resolved`) |
| `notifications` | in-app bell items, `read_at` |
| `tags`, `conversation_tags` | tagging |
| `templates` | quick-reply / approved WA templates |
| `audit_logs` | who viewed/replied/reassigned/updated what, when, from which IP |
| `settings` | JSONB key/value: routing mode, SLA minutes, business hours, holidays |
| `webhook_events` | `event_key UNIQUE` → duplicate webhook deliveries are dropped |
| `push_subscriptions` | Web Push (VAPID) endpoints per user |

## 4. Role visibility (backend-enforced)

Every list/detail query goes through `services/visibility.js`, which appends a SQL
predicate — the UI never decides what is visible:

| Role | Scope predicate |
|---|---|
| `member` | `c.assigned_to = me` **OR** `c.status = 'unassigned'` (the claim queue — required for manual routing; it exposes no other member's chats) |
| `admin` | `c.team_id = my_team` (all chats of members in the admin's team + team's unassigned queue) |
| `super_admin` | no predicate (all 40 members, all teams) |

`requireRole()` guards mutating routes (settings/users/teams = super admin only;
reassign = admin/super admin; SLA stats = admin team-scoped / super admin global).

## 5. Inbound pipeline (webhook → inbox)

1. `GET /api/webhook` — Meta verify-token handshake.
2. `POST /api/webhook` — **HMAC-SHA256 `X-Hub-Signature-256`** verification against
   `WA_APP_SECRET` (401 on mismatch, raw body required).
3. For each `entry[].changes[]`: insert `webhook_events(event_key = <message id>|<field>)`
   `ON CONFLICT DO NOTHING` — a duplicate delivery is dropped (**idempotency**).
4. **Status callbacks** → `UPDATE messages SET status` by `wamid`.
5. **Messages** → upsert customer → find-or-create conversation → attach message
   (`wamid UNIQUE` is a second idempotency guard) → routing (below) → unread++ →
   **SLA hook** → socket fan-out (`message:new`, `conversation:updated`).

**Routing** (`settings.routing_mode`, Super Admin configurable):
- **Returning customer** → always back to the same member (**sticky** — the conversation's
  `assigned_to` survives resolution; reassignment replaces it).
- `round_robin` → atomic cursor bump on `teams.round_robin_cursor`.
- `least_busy` → fewest `open/pending` chats among active members of the default team.
- `manual` → status `unassigned`, members pull from the **Unassigned** queue (`POST …/claim`).

## 6. Outbound pipeline (reply → Cloud API)

`POST /api/conversations/:id/messages`:
1. visibility check (assignee / team / any) → zod validation → **rate limit**.
2. **24-hour window check**: `now - last_incoming_at < 24h` allows free text; outside it
   only **approved templates** are accepted (client shows a template picker; API rejects
   free text with `428 WINDOW_CLOSED`).
3. insert `messages` row (`pending`) → call Graph API (`/messages` text | media | template)
   → store returned `wamid`, status `sent` (webhook advances delivered/read).
4. **SLA hook**: any agent reply cancels running timers, closes pending escalations.
5. audit log + socket events. Failures mark the row `failed` with the Graph error.

## 7. SLA & escalation engine (core)

Config in `settings` (Super Admin): `sla_l1_minutes = 15`, `sla_l2_minutes = 30`,
`sla_enabled`, `business_hours {enabled, timezone, days, start, end}`, `holidays[]`.

```
customer message                agent reply / reassign / resolve
     │                                    │
     ▼                                    ▼
 start L1 timer ────────────────► cancel timer (status=cancelled)
 (BullMQ delayed job,             escalation outcome = replied/
  deadline = addOpenMs(now,15))       reassigned | resolved
     │
     │ fires (15 min, no reply)
     ▼
 L1: conversations.sla_status='breached_l1'
     notify team Admin (in-app + socket + browser push + optional
     email/Telegram/WhatsApp)   + escalation row (level 1, pending)
     start L2 timer (deadline = addOpenMs(now, 30) — 30 min from
     the moment the Admin was notified)
     │
     │ Admin does not act within 30 min
     ▼
 L2: sla_status='breached_l2' → notify every Super Admin (same channels)
     + escalation row (level 2)
```

Rules implemented in `services/sla.js`:
- **Any reply** (member, admin or super admin) or **reassignment** stops the clock and
  closes pending escalations (`outcome=replied|reassigned`).
- **A new customer message restarts L1** — but only when no escalation is already in
  flight (once L1 has fired, the escalation proceeds to L2; the new message updates the
  chat, it does not un-breach it). Documented in TEST_PLAN.
- **Working hours**: `addOpenMs()` walks the deadline across closed periods and holidays
  so time only elapses inside business hours (timer effectively pauses outside them).
- Job handler re-checks DB state (timer still `running`, no reply since start) → safe
  against races; `jobId = sla-fire:<timerId>` + removal on cancel prevents double fires.
- Every fire/act is written to `escalations` (who, when, which chat) for reporting.

**Queue driver** (`QUEUE_DRIVER`): `bullmq` (default, uses Redis — production/Render) or
`memory` (in-process `setTimeout` driver for dev/tests without Redis). Same interface:
`scheduleFire(timerId, delayMs)`, `cancelFire(jobId)`, `setHandler(fn)`.

## 8. Real-time & notifications

- Socket.IO with **JWT handshake auth**; rooms: `user:<id>`, `team:<id>`, `global`.
- Events: `message:new`, `message:status`, `conversation:updated`, `typing`,
  `notification:new`, `sla:updated`, `escalation:new`.
- **Cross-process fan-out**: API and worker publish JSON to Redis channel
  `crm:events`; the API subscribes and re-emits into sockets (memory driver → direct emit).
- Notification channels (each toggleable): in-app bell (always), **Web Push** (VAPID),
  email (SMTP URL), Telegram (`TELEGRAM_BOT_TOKEN`), WhatsApp (template to a configured
  alert number). Worker sends the non-in-app channels; API sends socket events.

## 9. Security & non-functional

- bcrypt (cost 10) password hashing; JWT access (15 m) + refresh (7 d) **rotated on
  every use**, reuse of a revoked token revokes the whole token family.
- Webhook HMAC verification; `raw-body` preserved for the signature.
- Rate limits: global 300/15 min/IP, auth 10/15 min/IP, send 60/min/user.
- zod validation on every body/query; parameterized SQL everywhere.
- Secrets only via env (`WA_TOKEN`, `JWT_SECRET`, …); optional settings-store secrets
  encrypted with AES-256-GCM (`ENCRYPTION_KEY`).
- Audit log: `view_conversation`, `send_message`, `create_note`, `reassign`,
  `claim`, `status_change`, `settings_update`, `login`, … with IP + entity ids.
- Helmet, CORS allowlist, media files served only to authenticated users.
- Responsive UI: three-pane collapses to single-pane with list⇄chat toggle on mobile.

## 10. Build order (as requested)

1. **Auth & roles** — schema, migrations, JWT/refresh, `requireAuth`/`requireRole`, seed.
2. **Webhook & inbox** — signature, idempotency, inbound pipeline, visibility-scoped
   conversation/message APIs, sockets.
3. **Sending messages** — 24h window, templates, media, status webhooks.
4. **SLA engine** — timers, BullMQ worker, business hours, L1/L2, escalation center API.
5. **Notifications** — bell, push, email/Telegram/WhatsApp adapters.
6. **Analytics** — FRT, resolution time, SLA %, per-member/per-day charts.
7. **Frontend** — all pages, then docs (README, TEST_PLAN) and verification.
