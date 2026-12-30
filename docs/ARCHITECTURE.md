# ResiDine

**Architecture**

Tope Badejo

Project Manager

December 29, 2026

*Document standard: APA Style, 7th edition (American Psychological Association [APA], 2020); Times New Roman, per the project documentation standard.*

---

## Overview

ResiDine follows the three-part standalone architecture proven in the project's Northbridge Bank application: a static frontend, a serverless JSON API, and a Postgres database. Every business rule is enforced in the API layer, never only in the browser, because the server's tablet, the kitchen display, and the manager backend must always agree on the same order state, and because a client-side dietary check could be bypassed.

```
iPad / browser ──► Netlify static frontend (public/)
                        │  fetch /api/*
                        ▼
              Netlify Function (netlify/functions/api.js)
                        │  lib/app.js — routing, roles, rules
                        ▼
              Store interface (lib/store-*.js)
                 ├─ Supabase Postgres (production)
                 └─ In-memory + demo seed (local/tests)
```

## Components

**Frontend (`public/`).** One static page application with three role views (server, kitchen, manager), large touch targets, and high-contrast dietary badges. A service worker caches only the app shell; API calls are always live, and an order is displayed as Sent only after the API confirms storage (build plan §7, Limit 5).

**API (`lib/app.js`, `netlify/functions/api.js`).** A framework-free request handler, adapted to the Netlify Function event shape by a thin wrapper. The handler owns authentication, role checks, dietary evaluation, order state transitions, reporting, and audit logging, which keeps the whole rule set unit-testable without a network or a database.

**Stores (`lib/store-memory.js`, `lib/store-supabase.js`).** One interface, two implementations. The Supabase store speaks PostgREST with the service-role key held only in Netlify environment variables; the in-memory store powers local runs and the test suite with fictional demo seed data (`lib/seed.js`). All database access flows through this layer with parameterized requests — no SQL is built from user input anywhere in the codebase.

## Security Design

- **Passwords** are hashed with scrypt (Node.js `crypto`) with per-password random salts and constant-time verification; plaintext passwords are never stored or logged (`lib/auth.js`).
- **Sessions** are random 256-bit tokens; only their SHA-256 hashes are stored server-side, and the token travels in an HTTP-only, SameSite=Lax cookie. Logout and deactivation revoke sessions.
- **Lockout**: a manager-configured number of failed logins (3–10, default five, stored as `facility_settings.login_attempts`) locks an account for 15 minutes. The login route reads the setting on every attempt, so a change takes effect immediately (Wave 7).
- **Authorization** is checked on every route against the caller's role (server, kitchen, manager, and the Wave 5 `kiosk` device role, which can reach only the self-ordering endpoints); the frontend merely hides what a role cannot use — hiding is never the control.
- **Dietary hard stops** are evaluated server-side at send time (`lib/dietary.js`). An override requires a manager's own credentials in the send request, is verified server-side, marks each overridden item, and writes an `audit_log` row naming the item, seat, resident, and conflicts.
- **Secrets**: the Supabase service-role key exists only in Netlify environment variables. `.env.example` carries variable names only, and `.gitignore` excludes `.env` files from the repository.
- **Data minimization**: the system stores only what dining service needs — resident identity and apartment, dietary records the dining team documents, preference notes, and order history. Demonstration data is fictional and labeled as demo.

## Data Model

Twenty-one tables (see `supabase/schema.sql`): the fourteen Wave 1 tables (`facility_settings`, `staff_accounts`, `sessions`, `residents`, `resident_dietary`, `resident_favorites`, `menu_items`, `dining_tables`, `parties`, `party_seats`, `orders`, `order_items`, `shifts`, `audit_log`) plus the Waves 2–6 additions (`meal_plans`, `resident_plan_accounts`, `plan_transactions`, `preorders`, `preorder_items`, `check_payments`, `handover_notes`). Order items are always per seat, never pooled, so a plate is traceable to a person. Order status history is stored as JSON on the order row, recording who moved the order and when; reports and the kitchen load view are computed from these real rows — no figure in the system is estimated or fabricated. Schema migrations carry explicit `grant all privileges … to service_role` statements, a standing lesson from the Northbridge build. The Waves 2–6 schema changes are additive (`add column if not exists`, `create table if not exists`) so the file can be re-run over a Wave 1 database safely. Wave 7 adds no tables; it adds two columns to `facility_settings` (`login_attempts`, and `features` as JSON) under the same additive rule.

## Order Lifecycle

Dine-in: `sent → preparing → ready → served`. In-room/tray orders (B-06) carry `order_type = 'in_room'` and use their own delivery flow: `sent → preparing → ready → out_for_delivery → delivered`; an in-room order can never be marked "served," and a dine-in order can never enter the delivery flow. `cancelled` is a guarded side-exit from any open state, and recall reopens a ready or served ticket to `preparing` for corrections. Transition rules, including which role may perform each move and the rule that only the sending server completes a delivery, live in `lib/orders.js` and are covered by unit tests. Cancelling an order refunds its meal plan charges exactly once (see below).

## Meal Plans (Wave 2)

Plan evaluation lives in `lib/plans.js` and runs inside the same send path as dietary evaluation (`evaluateSend` in `lib/app.js`), so every channel that can create an order — server ordering, pre-order release, and self-ordering — applies identical rules. An item's cost is its menu price in cents under a credits plan, or its `plan_cost_units` under a meals or points plan. An item flagged `plan_eligible = false`, or a charge that would overdraw an account whose plan blocks overages, produces a hard stop in the same 422 response shape as a dietary conflict; the manager override covers both kinds, and each overridden item is audit-logged. Successful sends deduct balances and write `plan_transactions` ledger rows (charge, plus a separate overage row when an allow-policy plan goes negative). Cancellation reverses charges with refund rows, guarded so a second cancel attempt cannot refund twice. Guests never charge a plan; guest seats settle through split checks.

## Pre-Orders (Wave 3)

A pre-order is a resident, a future service date and meal period, and a set of items, moving through `open → pending_review → approved | needs_adjustment | no_service → released`. Dietary hard stops are evaluated at creation and at every edit. Review is manager-only. Release converts an approved pre-order into a party, order, and items through the standard send path — re-running dietary and plan evaluation at that moment, because a resident's record may have changed since approval — and stores the released order's ID on the pre-order.

## Coursing and Split Checks (Wave 4)

Coursing is a property of order items: `course` (1 upward) and `course_status`. Course 1 is `fired` at send; later courses start `held` and are flipped to `fired` by the kitchen or a manager through the fire-course endpoint. Split checks are computed, not stored: `splitChecks` in `lib/orders.js` groups an order's items into one check per resident and one per guest seat using the price snapshot stored on each item at send time, so later menu price changes never rewrite history. Settlements are stored in `check_payments`, one row per check, with method and settler recorded and audited.

## Self-Ordering (Wave 5)

Self-ordering devices sign in with a staff account of role `kiosk`. That role's only ordering route is `POST /self-orders`; it cannot create parties, read staff or plan backends, or reach manager functions. A self-order builds its party and seat server-side for the chosen resident, runs the standard evaluation with overrides disabled, and — for in-room mode — targets the in-room table and the delivery status flow. The family menu page (`GET /public/menu`) is the only unauthenticated route besides login/setup; it returns menu fields only and is tested to expose no resident data.

## Photo Handling and Consent (B-05)

A resident photo supports identity confirmation at the table, which matters most in memory care settings. The handling rules are part of the design, not an afterthought:

- **Manager-only.** Only a manager account can upload or remove a photo; servers and kitchen staff cannot.
- **Consent is recorded, not assumed.** An upload is accepted only when the request affirms that the resident or their representative consented to the photo being stored for identity confirmation. The record keeps the consent flag, the uploading manager, and the timestamp on the resident row, and the upload writes an audit-log row. Removal clears the image and the consent fields and is likewise audited.
- **Storage.** The photo is stored as an image data URL in the `photo_data_url` column of the resident record, through the API only — there is no separate file store and no external image service. Uploads are limited to png/jpeg/webp data URLs of at most 700,000 characters (roughly 500 KB), which is sufficient for an identity thumbnail and keeps records small.
- **Exposure.** List and lookup responses carry only a `has_photo` indicator; the image itself is returned only on a single-resident read, to a signed-in staff account. Photos never appear on the public family menu page.
- **Demo data.** No demo resident has a photo; the seed contains no images of real people.

## Optional Modules and the Manager Dashboard (Wave 7)

The optional-module registry lives in `lib/features.js`: eight modules that exist in the application (voice-assisted ordering, Spanish toggle, nutrition summaries, station routing, in-room delivery, self-ordering, menu board, printed tickets), each declared with how it is enforced. State is stored as a JSON object on the `facility_settings` row (`features` column); `normalizeSettings` expands it into the full effective state on every read (absent key = on), so a manager's change in the Features & Plugins panel (`GET /features`, `PATCH /settings`) is honored on the very next request with no restart. Enforcement is honest by construction: a module the server can see is refused by the API when off — `POST /self-orders` answers 403, `GET /public/menu-board` answers 404, an in-room order answers 403, the `station` query parameter on `GET /orders` is ignored, and nutrition values are withheld from order bundles and the public menu (`nutrition: null`, `nutrition_source: 'disabled'`). Interface-only modules (voice input, the Spanish toggle, printed tickets) have their state delivered through `GET /settings`, and the frontend removes their controls when off. Unknown module ids and non-boolean values in a settings patch are refused with a 400 rather than stored.

The menu board is a separate static page (`public/board.html`, `public/board.js`) that polls `GET /public/menu-board` every 60 seconds. The route is public and menu-only, under the same privacy rule as the family menu: no resident, dietary-profile, order, or staff data is ever included, and the payload is tested for exactly that. The board highlights the meal period currently being served by time of day and marks 86'd items as sold out.

The manager home dashboard (`GET /reports/dashboard`, manager-only) computes its tiles from the day's real rows: order counts by status, covers served (distinct seats with items on orders that reached served or delivered), average send-to-ready from status history, and open alerts (the day's dietary-override count from the audit log, staff accounts currently inside a lockout window, and active residents with no order yet today). No figure is estimated or carried over from another day.

## Presentation Layer and the Floor View (Wave 8)

Wave 8 rebuilt the presentation layer without changing the rules beneath it. The design system in `public/styles.css` is token-based (palette, radii, shadows, type scale) with a warm food-service language on the deep brand green; kitchen surfaces scope a dark control-room theme to `#view-kitchen` only. Pure rendering and derivation helpers that need no DOM live in `public/viewkit.js`, loaded before `public/app.js` in the browser and required directly by the test suite under Node: floor-state derivation (`floorStates`, `floorGridHtml`, `floorListHtml`), the client-side dietary warning mirror (`checkConflicts`), and the manager chart builders (`donutCss`, `barRowsHtml`). Because these are pure functions of their inputs, they are unit-tested from fixture data; the DOM wiring around them is covered by code review and the API suite.

The floor view is fed by one additive route variant: `GET /orders?scope=floor` returns today's non-cancelled orders as light rows (id, party and table ids, table label, venue, status, server name, meal period, send time, distinct seat count, item count). It deliberately carries no resident names and no item detail, so any signed-in staff role may read the room's state. Order bundles also gained a `table_id` field (additive; taken from the order's party). The client derives each table's state from the latest order at that table; a table whose only orders are cancelled reads free, and the in-room tray pseudo-table is excluded from the floor. The client-side conflict banner mirrors `lib/dietary.js` rule-for-rule so a server sees a warning while building an order, but it can neither block nor allow a send: enforcement remains exclusively the server-side hard stop (with manager override) in the send path, exactly as in earlier waves. Artwork is original and local: drawn SVG category tiles in the client, and four generated illustrations under `public/img/` used by the sign-in hero and the menu board. No external asset is hotlinked, which keeps the offline shell honest.

## Getting Started, Demo Data, Menu Cycles, Production, Feedback, and Statements (Wave 9)

Four additive tables support Wave 9 (`demo_loads`, `menu_cycles`, `menu_cycle_slots`, `order_feedback`), each created with `if not exists` and an explicit service_role grant in `supabase/schema.sql`; both store implementations expose them through the same table interface, so the API code is store-agnostic as in earlier waves. The four new capabilities also register in the Wave 7 module registry (`lib/features.js`, twelve modules in total) as server-enforced modules: when a manager turns one off, its routes answer 403 and — for the cycle planner — menu resolution falls back to the full menu, exactly as if no cycle existed. The getting-started checklist and the demo loader are core manager tools and are deliberately not modules.

**Demo data.** A demo load is a data operation, not a mode: `POST /demo-data/load` (manager-only) builds the seed dataset with `buildSeed()` and inserts it with id remapping — seed text ids are not valid database ids, so each inserted row's assigned id is captured, foreign keys are rewritten through the remap, and the resulting manifest of real ids is stored in `demo_loads`. A demo staff login colliding with an existing account is skipped (and its roster rows with it) rather than overwriting a real credential. `POST /demo-data/remove` deletes by manifest, children before parents, and handles referential history honestly: seats pointing at demo residents become guest seats, and any demo record a foreign key protects (because a real order referenced it during exploration) is retired — deactivated, or hidden and marked 86'd for menu items — with the per-table outcome (removed / retired / failed) returned in the response and written to the audit log alongside `demo_data_load` / `demo_data_remove` entries. Because presence is computed from the manifest against live rows, `settings().demo_data` — the value behind the demo banner — is true exactly when demo records remain, in the seeded demo store and in a loaded production store alike. The getting-started checklist (`GET /manager/getting-started`, manager-only) uses the same manifest in the opposite direction: it counts only non-demo rows, so demo data can never masquerade as completed setup.

**Menu cycles.** Resolution is split so the rules stay testable: `lib/cycles.js` is pure math (validation, day indexing with wrap in both directions, position detail, slot bucketing with de-duplication), and the API layer loads the active cycle and its slots and applies the result. `resolvedMenu(date)` returns the cycle's items for a date only when the planner module is enabled and a cycle is active; otherwise callers use the full menu, which keeps every pre-Wave-9 behavior intact when no cycle exists. The three menu reads (`GET /menu` with an optional `?date=`, `GET /public/menu`, `GET /public/menu-board`) share this resolver, and their payloads name the source (`menu_source: 'cycle' | 'full'`, plus the cycle name) so no surface silently presents a partial menu as the whole menu. Resolved items are the live `menu_items` rows, so the send path's dietary evaluation and plan charging — which read items by id — are untouched. At most one cycle is active: activation (at creation or via patch) deactivates the others, and shortening a cycle deletes slots beyond its new length. The planner UI offers one multi-select per day-and-meal slot; the preview endpoint (`GET /menu-cycles/preview`) resolves any date through the same code path the daily menus use, so what the manager previews is what the room will serve.

**Production sheet.** `GET /reports/production` aggregates two sources and labels them in the response (`sources`): pre-orders in `approved` or `released` status for the date and meal, and the day's sent orders for that meal (cancelled excluded), counting quantities by item and carrying each item's station for grouping. It is a count of recorded demand at build time — the sheet and its print view say when it was built and that the kitchen display remains the live record; nothing is forecast or padded.

**Feedback.** `order_feedback` holds at most one row per order (unique constraint in the schema; the API also checks and answers 409). Creation is state-gated on the order itself — only `served` or `delivered` orders accept feedback — and role-gated to the surfaces that may collect it (kiosk, server, manager). The kiosk/in-room prompt is driven by `GET /residents/:id/feedback-due`, which returns the resident's newest completed order lacking feedback, or nothing; order bundles carry the order's feedback so the server's card shows the same state. The manager report aggregates averages overall and per meal period and lists recent comments with resident attribution; ratings are dining feedback about a meal, stored with the order, and are never used to alter dietary or plan records.

**Statements.** `statementFor(resident, month)` is the single computation behind the summary list, the per-resident detail, the CSV export, and the print view: settled `check_payments` rows whose `settled_at` falls in the month, and `plan_transactions` rows for the resident in the month, summed by kind, with settled amounts also broken down by payment method. No other rows are read, so a statement can always be traced back to the checks and ledger entries it lists; the detail response returns those rows. The CSV mirrors the Wave 6 billing export's conventions (header row, escaped cells, attachment filename carrying the month).

**Interface round 2.** Designed empty states are produced by a pure `emptyState` helper in `public/viewkit.js` (unit-tested like the other view helpers) and used on the floor view, lookup, residents, menu management, kitchen display, server orders, and reports; each names what belongs on the screen and the action that fills it. Skeleton rows reuse the card shapes and the existing reduced-motion rule stills their shimmer. Large-text mode is a body class toggled from a stored per-device preference (`localStorage`), scoped to the resident-facing surfaces (`#view-self` in the app and the board page, which reads the same key); it changes presentation only and is not a facility setting.

## Password Reset by Emailed Code (Wave 10)

Staff accounts carry an optional `email` column (additive; the first manager's email is required at setup and format-validated, and a manager can set, edit, or clear any account's email from the Staff screen — the change is audit-logged by field name, never by value). The sign-in screen's "Forgot password?" flow runs on two public routes. `POST /password-reset/request` always answers the same generic 200 ("If an account matches, a code has been sent") whether the login name is unknown, the account has no email, or a code was issued, so the route cannot be used to enumerate accounts. When a code is issued, a row is written to the additive `password_resets` table holding only the SHA-256 hash of the 6-digit code (salted with the account id), a 10-minute expiry, an attempt counter, the request IP, and a `delivery_status`. A new request retires the account's previous unused codes, so only one code is ever active. Requests are rate-limited to three per account per hour, with a soft cap of ten per source IP per hour. `POST /password-reset/confirm` checks the hash, the expiry, and the attempt counter — five wrong codes burn the code — behind one generic error message; a short new password (fewer than 8 characters, the setup policy) is refused separately, since password policy is not a secret. On success the password hash is replaced through the existing scrypt path, the code is marked used, **all of the account's sessions are revoked**, any failed-attempt counter and lockout are cleared, and the reset is audit-logged with the account as actor and the channel recorded as `email-otp`.

Delivery is handled by `lib/mailer.js`, an injected dependency of the application factory in the same way the store is (tests inject a fake with an outbox and complete the flow end to end). The transport is a minimal SMTP client implemented over `node:tls` / `node:net` (EHLO, AUTH LOGIN, MAIL FROM, RCPT TO, DATA; implicit TLS on port 465, STARTTLS when offered on other ports). The project is standard-library-only — `package.json` declares no dependencies — and the SMTP exchange needed for Gmail is small and well understood, so a hand-rolled client was chosen over adding nodemailer and changing the project's dependency posture. Configuration is environment-only (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`). Honesty rule: when `SMTP_USER` / `SMTP_PASS` are not set, the mailer reports itself unconfigured, the reset row is recorded with `delivery_status: 'not_configured'` (a send failure records `'failed'`), the server logs the fact, and `GET /settings` carries `mail_configured: false`, which the manager's Settings screen renders as a plainly worded notice that reset codes cannot be sent. The application never reports an email as sent when it was not.

## Integrations (Wave 6)

The billing export (`GET /reports/export.csv`, manager-only) renders one CSV row per order item with its check assignment, price snapshot, plan charge, and settlement state, for import into the facility's own accounting system. The EHR/ADT entry in `GET /integrations` reports `not_connected` with the reason stated plainly: a live interface requires a real facility partner, that partner's interface credentials and data agreement, and its own compliance review. No EHR endpoint is stubbed to imitate a connection, and no resident data leaves the system through any integration in this build.

## References

American Psychological Association. (2020). *Publication manual of the American Psychological Association* (7th ed.). https://doi.org/10.1037/0000165-000
