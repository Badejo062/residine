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

## Integrations (Wave 6)

The billing export (`GET /reports/export.csv`, manager-only) renders one CSV row per order item with its check assignment, price snapshot, plan charge, and settlement state, for import into the facility's own accounting system. The EHR/ADT entry in `GET /integrations` reports `not_connected` with the reason stated plainly: a live interface requires a real facility partner, that partner's interface credentials and data agreement, and its own compliance review. No EHR endpoint is stubbed to imitate a connection, and no resident data leaves the system through any integration in this build.

## References

American Psychological Association. (2020). *Publication manual of the American Psychological Association* (7th ed.). https://doi.org/10.1037/0000165-000
