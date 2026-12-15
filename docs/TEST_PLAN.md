# Test Plan — WhatsApp CRM (SLA escalation focus)

This document covers the manual QA script and the automated suite. The automated
integration test (`server/tests/integration.test.js`) executes §2 end-to-end against a
real PostgreSQL on every `npm test`.

---

## 1. Test environment

| Item | Value |
|---|---|
| Stack (local) | `npm run dev` (API :4000, worker, web :5173) + Postgres + Redis |
| Stack (live) | <https://central-whatsapp-crm.vercel.app> — Vercel + Supabase, `QUEUE_DRIVER=cron` |
| Data | `npm run migrate && npm run seed` (live DB is already seeded with the same demo accounts) |
| Accounts | `super@crm.test` / `admin1@crm.test` / `member01@crm.test` (seeded passwords) |
| Fast SLA (optional) | Settings → set L1 = **0.1 min (6 s)**, L2 = **0.2 min (12 s)** for quick manual runs |
| Live SLA ticking | On Vercel there is no worker: timers fire **request-driven** (keep a tab open — the 4 s delta poll ticks them — or trigger an inbound webhook) plus a daily cron sweep. The same flows apply, just keep the app open. |
| WA simulation | Signed webhook POST (see README §2.4) or the Meta test number |

---

## 2. Core SLA flow — member miss → L1 → admin miss → L2 → recovery

**Preconditions:** routing mode `round_robin`, SLA enabled, L1 = 15 min, L2 = 30 min
(or the fast values above). The team has an active Admin and at least one member.

### Step 1 — customer writes, clock starts

| # | Action | Expected |
|---|---|---|
| 1.1 | POST a signed inbound webhook for a **new** customer | Chat appears in the shared inbox within ~1 s (socket push); status per routing mode; `sla_status = waiting`; a `sla_timers` row (level 1, `running`) exists with `deadline_at ≈ now + L1` |
| 1.2 | Repeat the **same** webhook payload | API returns `duplicates: 1`; message count unchanged (idempotency) |
| 1.3 | Member opens the chat (audit) | `audit_logs` gains `view_conversation`; unread clears |

### Step 2 — member misses the window (L1)

| # | Action | Expected |
|---|---|---|
| 2.1 | Wait L1 without replying | `sla_status = breached_l1`; `escalations` row level 1, `outcome=pending`, `notified_user_id` = team Admin; new `notifications` row `sla_l1` for the Admin; Admin's bell shows the alert (real-time, no refresh) |
| 2.2 | Check Escalation Center | Chat listed with **L1 badge** and a live countdown *“L2 in mm:ss”* (L2 timer exists, `running`, deadline = L1-fire + L2 minutes) |
| 2.3 | Check the chat header | Badge `SLA Breached – L1` (pulsing) |
| 2.4 | Optional channels enabled? | Browser push / email / Telegram / WhatsApp `sla_alert` delivered to the Admin |

### Step 3 — admin misses too (L2)

| # | Action | Expected |
|---|---|---|
| 3.1 | Admin does **not** reply or reassign for L2 minutes | `sla_status = breached_l2`; new `escalations` row level 2 (one per Super Admin, `pending`); `notifications` `sla_l2` for every Super Admin; bell + channels fire |
| 3.2 | Escalation Center | Item now shows **L2**, pulsing *“breached mm:ss ago”* |
| 3.3 | Re-trigger the customer's message while escalated | **No new timer** — escalation stays in flight (L2 countdown unchanged) |

### Step 4 — recovery (any staff action stops the clock)

| # | Action | Expected |
|---|---|---|
| 4.1 | Member (or admin) **replies** | Message sent (201); pending escalations → `outcome=replied`, `acted_at/acted_by` set; running timers cancelled; notification storm stops |
| 4.2 | *Alternative:* Admin **reassigns** the chat | Same cancellation, `outcome=reassigned`; new owner notified in-app |
| 4.3 | *Alternative:* Someone sets status **Resolved** | `outcome=resolved`, `resolved_at` set |
| 4.4 | Customer writes again after recovery | **Fresh cycle**: `sla_status=waiting`, new level-1 timer, previous breach badges cleared |
| 4.5 | Settings → L1/L2 changed | Next timer uses the new values (existing running timers keep their deadlines) |

### Step 5 — business hours (toggle on)

| # | Action | Expected |
|---|---|---|
| 5.1 | Enable business hours 09:00–18:00, Mon–Fri, timezone Asia/Dhaka | New timers compute `deadline_at` inside the next open window (e.g. timer started 17:55 + 15 min → deadline next morning 09:10) |
| 5.2 | Add tomorrow as a holiday | Deadline skips the holiday |
| 5.3 | Fire outside hours (edge) | Handler re-arms at `nextOpenStart` instead of breaching |

---

## 3. Visibility & roles

| # | Action | Expected |
|---|---|---|
| 3.1 | Member A lists conversations | Only A's assigned chats **+ Unassigned queue** — never B's chats (verified by `tests/integration.test.js`) |
| 3.2 | Member A requests B's conversation id directly | **404** (existence hidden, not 403) |
| 3.3 | Member replies to an unassigned chat | **409 `CLAIM_REQUIRED`** — must claim first |
| 3.4 | Admin lists conversations | Whole team incl. team's unassigned queue; other teams' chats absent |
| 3.5 | Admin reassigns a chat to another team's member | **400 `TEAM_MISMATCH`** |
| 3.6 | Super Admin lists | All teams, all 40 members |
| 3.7 | Member calls `/api/users`, `PUT /api/settings`, `/api/audit` | **403** |
| 3.8 | Member B opens escalation center | Only escalations of B's own chats |

---

## 4. Messaging

| # | Action | Expected |
|---|---|---|
| 4.1 | Reply inside 24h window | 201, message row `pending→sent` with `wamid`; webhook `statuses: delivered/read` advances ticks in the UI |
| 4.2 | Reply outside 24h with free text | **428 `WINDOW_CLOSED`** + banner in UI |
| 4.3 | Reply outside 24h with template | 201, kind `template` |
| 4.4 | Send image/document/voice note | Media downloaded to `MEDIA_DIR`, rendered in history; WA receives it |
| 4.5 | Add internal note | Yellow note in history, **not** sent to WhatsApp, SLA clock **not** stopped |
| 4.6 | Status webhook for unknown wamid | Ignored gracefully |
| 4.7 | Two admins reply simultaneously | Both succeed; SLA cancel idempotent |

---

## 5. Routing

| # | Mode | Action | Expected |
|---|---|---|---|
| 5.1 | `round_robin` | 3 new customers | Assigned to members 1,2,3 of the default team (cursor cycles) |
| 5.2 | `least_busy` | Customer arrives | Goes to member with fewest open chats |
| 5.3 | `manual` | Customer arrives | Status `unassigned`; member sees it in claim queue; claim → `open` + `assignments.source=manual_claim` |
| 5.4 | any | **Returning** customer (resolved chat) | Same assignee (sticky), status reopens `open`, old messages intact |
| 5.5 | any | Assigned member deactivated | Chat returns to queue and auto-routes (auto modes) |

---

## 6. Auth & security

| # | Action | Expected |
|---|---|---|
| 6.1 | Login wrong password | 401, no tokens |
| 6.2 | Refresh token reuse after rotation | 401 `REFRESH_REUSED`, whole family revoked |
| 6.3 | Webhook with bad HMAC | 401 |
| 6.4 | Webhook without `WA_APP_SECRET` in production | 401 (fail closed) |
| 6.5 | 15 rapid wrong logins | 429 rate limited |
| 6.6 | `GET /api/media/<path traversal>` | 400 |
| 6.7 | Settings → Audit log | Shows who viewed/replied/reassigned which chat, with IP |

---

## 7. Analytics & reporting

| # | Action | Expected |
|---|---|---|
| 7.1 | Super admin summary | FRT avg, resolution avg, SLA compliance % = (timers − fired)/timers |
| 7.2 | Admin summary | Same numbers **restricted to their team** |
| 7.3 | Member summary | Only their own chats (0s elsewhere) |
| 7.4 | Timeseries | One bucket per requested day; breaches counted on fire day |
| 7.5 | Team view | Per-member open/pending/FRT/breaches; “View inbox” opens filtered inbox |
| 7.6 | Global view (super) | All 40 members grouped by team; per-member inbox viewer lists their chats |

---

## 8. Automated suite

```bash
npm test        # 67 tests, ~10 s
```

| File | Covers |
|---|---|
| `businessHours.test.js` | Deadline pause math: after-hours, weekends, holidays, boundaries |
| `sql.test.js` | Placeholder composition, `renumber` splicing, LIKE escaping |
| `visibility.test.js` | Role predicates (row level + SQL), reply/reassign gates, 404 hiding |
| `signature.test.js` | HMAC accept/reject, missing/malformed headers, fail-closed in prod |
| `integration.test.js` | Login + refresh rotation/reuse, signed webhook → inbox, duplicate drop, status callbacks, claim flow, role-scoped lists, **full §2 SLA flow with scaled timers**, 24h window + template, escalation center scope, analytics KPIs, settings/audit permissions, `/api/events/delta` windowing + role scoping, lazy queue init, media store backends |

CI: `npm test && npm run build` on every push (no external services needed —
Postgres is embedded for tests). After a production deploy run the live smoke test:

```bash
gh workflow run smoke.yml   # healthz db:ok → seeded login → authenticated inbox read
```

---

## 9. Sign-off checklist

- [ ] §2 SLA flow passes with production values (15/30 min) **and** scaled values
- [ ] §3 visibility matrix passes for all three roles
- [ ] §4 messaging incl. 24h window + templates
- [ ] §5 routing incl. sticky return
- [ ] §6 security checks
- [ ] Mobile responsive smoke (375 px): list ⇄ chat ⇄ details navigation
- [ ] Multi-user realtime: two browsers see new messages/notifications without refresh (live: delta polling refreshes within ~4 s)
- [ ] Production smoke: `gh workflow run smoke.yml` green, Meta webhook handshake echoes the challenge at `/api/webhook`
