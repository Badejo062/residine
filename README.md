# ResiDine (working name)

A senior living dining ordering platform. Servers take resident meal orders on an iPad at the table — resident lookup by name or apartment number, tables of one, two, or four and party tables from five seats upward with no maximum — seats are added one by one for as long as the server keeps adding, orders across breakfast, lunch, dinner, beverages, alcohol, and dessert — and send the whole order to the kitchen with one tap, replacing the paper-pad-and-desk-computer workflow still used in communities like the example setting in the plan.

**Project Manager:** Tope Badejo
**Status:** Waves 1–6 live at https://residine.netlify.app (December 29, 2026). Wave 7 (interface, graphics, and plugins) built locally the same day — automated tests passing (70/70, 0 skipped) — pending the deployment steps in "Deploy steps" below. Wave 6's live EHR connection is deliberately not built: only the honest interface layer and status reporting exist (see "Wave 6" below).

## The plan

The complete build plan — benchmark, architecture, data model, screens, wave scope, honest limits, test plan, and PM track — lives at:

`~/workspace/proactivity/residine-build-plan-dec29.md`

Read it before building. It follows APA 7th edition formatting with in-text citations and References, in Times New Roman, per the project documentation standard.

## Benchmark (summary)

Category leaders benchmarked from their own product pages: **MealSuite POS for Senior Living** and **FullCount** (senior living dining POS), with **Toast KDS** and **Square KDS** as the kitchen-display interaction standard. The plan's §2.5 gap list binds Wave 1; §2.6 is the full category feature checklist; §2.7 lists where ResiDine goes past the benchmark (live order tracking for servers, one-tap send, dietary hard-stops, resident favorites/quick-repeat, offline-tolerant iPad flow, real-time kitchen load view, voice-assisted ordering). The bar is best in category, not a copy.

The app is built for senior living communities whose dining rooms still run on paper — it exists to fix that gap in the category; communities are the setting it serves, never competitors.

## Architecture

Same standalone ownership pattern as the Northbridge Bank app:

- Static tablet-first frontend, hosted on Netlify
- Netlify Functions JSON API (all business rules enforced server-side)
- Supabase Postgres (service-role key only in Netlify environment variables; explicit `service_role` grants in every migration)
- Per-server accounts with scrypt/bcrypt password hashing, server-side sessions, roles: server / kitchen / manager
- Live order status flow: Sent → Preparing → Ready → Served

## Scope (summary)

**Wave 1:** Staff accounts and login with lockout; resident directory with lookup by first/last name or apartment number; dietary profiles (diet type, texture, allergies) with hard-stop enforcement and manager override; menu management by meal period and category (including alcohol and dessert); table builder with quick-start sizes (table of 1, 2, or 4, and party table from 5 upward) and unlimited seats added one by one, seat by seat; per-seat order entry with modifiers, favorites/"the usual," and quick-repeat; one-tap Send; kitchen display with ticket age colors, recall, and a real-time kitchen load view; offline-tolerant ordering flow; daily roster; core manager reports. Demo seed data only, labeled as demo — no real facility data.

**Wave 2:** Meal plans (credits / meals / points) with declining balances, item-level eligibility enforced at ordering in the same hard-stop send path, manager-configured overage rules (allow/block), balances visible at lookup and order entry, a charge ledger with adjustments, period resets, and refunds on cancellation.

**Wave 3:** Pre-ordering for later dates and meal periods with manager review-and-approve before the kitchen (open → pending review → approved / needs adjustment / no service), and release of approved pre-orders with dietary and plan rules re-checked at release.

**Wave 4:** Coursing (course 1 fires on send; later courses held until fired) and split checks (one check per resident, one per guest seat; settle by plan, card, cash, or room charge — a guest check can never hit a resident's plan).

**Wave 5:** Resident self-ordering (dining-room kiosk mode and in-room mode) on a dedicated kiosk device account, with the same server-side hard stops and no override path; a public family-facing menu page (menu data only); voice-assisted ordering for servers as an accelerator on the touch flow (speech fills notes or triggers "the usual"/quick-repeat where the browser supports it; sending always passes the hard stops).

**Wave 6:** Billing/accounting CSV export from manager reports — built. EHR/ADT integration — interface layer and honest status reporting only ("not connected"): a live connection requires a real facility partner, its credentials and data agreement, and its own compliance review. Nothing about the EHR link is simulated or faked.

**Wave 7:** The interface, graphics, and plugins wave. A token-based design system (gradients, inline-SVG icon set, larger tablet touch targets, transitions) across all screens; a branded sign-in screen; a manager home dashboard whose tiles (orders today by status, covers served, average send-to-ready, open alerts) are computed from the day's real rows; a polished kitchen display (clearer age escalation, per-station color chips); a read-only dining-room menu board at `/board.html` (menu data only, auto-refreshing, same privacy rule as the family menu); a manager **Features & Plugins** panel listing the eight optional modules that actually exist (voice ordering, Spanish toggle, nutrition summaries, station routing, in-room delivery, self-order kiosk, menu board, printed tickets) with real on/off state in facility settings — server-visible modules are refused by the API itself when off (the self-order route answers 403, the menu board route 404, in-room orders 403, station filtering is ignored, nutrition values are withheld); a manager-controlled **failed-login attempts** setting (3–10, default 5, lockout length shown) that the login route reads on every attempt; and a print-styled kitchen ticket (allergen banner, station sections, course and seat on every line).

**Backlog items built in the same pass:** resident photo on the profile with recorded consent (B-05; manager-only upload, see the photo-handling note in `docs/ARCHITECTURE.md`), in-room/tray delivery order type with its own delivery status flow (B-06), Spanish staff-screen toggle (B-08; static screen text), end-of-shift handover notes (B-09), nutrition summaries from facility-entered values only, kitchen station routing filters, a printed ticket fallback, and multi-venue support (dining room, bistro, café, in-room). Wave 1 backlog: guest seats (B-01), kitchen 86 board (B-02), missed-meal alert (B-03), birthday/anniversary flags (B-04), preference notes (B-07).

**Wave 8:** The design upgrade wave — every screen taken to the benchmark's presentation standard, screen by screen (patterns only; no vendor branding, copy, or imagery — all artwork is original: drawn SVG category tiles and four illustrations generated for this project under `public/img/`). Split-screen sign-in; a visual **dining-room floor view** as the server home centerpiece (live table state cards, tap to start or open a table, list-view toggle) fed by a light, additive `GET /orders?scope=floor` feed with no resident names; resident **profile cards** with "the usual" visible; order entry rebuilt with a category rail, visual item cards, a per-seat rail, a running ticket panel, and a full-width dietary-conflict warning banner that mirrors the server rules while building (the server hard stop at Send is unchanged); a dark control-room kitchen display with station lanes and oversized ages; real-data charts on the manager home (status donut and bars from the dashboard endpoint's counts); menu management grouped by period as visual cards; and a full-screen menu board with per-period illustrations and a spotlighted now-serving period. Pure rendering helpers live in `public/viewkit.js`, shared by the browser and the test suite. The database schema is unchanged; the service-worker cache is `residine-shell-v7`.

**Wave 9:** The massive-rollout wave. A manager **Getting started** checklist on the manager Home (add residents → build the menu → create staff accounts → take the first order), each step checked off from real data — demo records never count toward real setup. A manager-only **demo data loader**: one click loads the fictional seed dining room (residents, menus, staff logins, meal plans) into a live facility, every record flagged through a stored manifest; one click on **Remove demo data** purges exactly those records and nothing else (records that live order history references are retired rather than deleted, so history stays intact). The demo banner is derived from demo records actually present, never from a flag alone. A **menu cycle planner** (manager): rotating cycles of 1–6 weeks with dishes assigned to day-of-cycle + meal period slots and a preview of any date's effective menu; while a cycle is active, the daily menu on order entry, the kitchen screen, the family menu, and the dining-room board resolves from the cycle — and dietary hard stops and meal-plan rules apply to cycle dishes through the same paths as always. A **kitchen production sheet**: per-meal counts by item and station from approved/released pre-orders plus the day's sent orders, sources named on the sheet, printable. **Resident meal feedback**: a one-tap rating (five faces, 1–5) with an optional comment, offered only after an order is served or delivered — on the kiosk/in-room surface and the server's order card — with a manager report of averages and recent comments by meal period. **Month-end resident statements**: per-resident totals from settled checks and the meal-plan ledger for a chosen month, printable per resident and exportable as CSV; a quiet month shows honest zeros. Interface round 2: designed empty states that teach the next action on every major screen, skeleton loading states, and a **large-text mode** for the resident-facing surfaces (kiosk, in-room, board) persisted per device. The four new capabilities (cycle planner, production sheet, feedback, statements) register in Features & Plugins as server-enforced optional modules; getting started and the demo loader are core manager tools, not toggles. Schema gains four additive tables (`demo_loads`, `menu_cycles`, `menu_cycle_slots`, `order_feedback`) with service_role grants; the service-worker cache is `residine-shell-v8`. The suite stands at 88 tests passing, 0 skipped.

**Wave 10:** Forgot password by emailed one-time code. Staff accounts gain an `email` (required for the first manager at setup; a manager sets or clears any account's email from the Staff screen; demo accounts use fictional `@example.invalid` addresses). The sign-in screen's "Forgot password?" flow sends a 6-digit code to the email on file: the request route answers generically in all cases (no account enumeration), only the code's SHA-256 hash is stored (additive `password_resets` table), codes expire in 10 minutes, burn after five wrong tries, are single-active per account, and are rate-limited per account and per IP; a successful reset revokes all of the account's sessions and clears any lockout, audit-logged as the `email-otp` channel. Delivery is a standard-library SMTP client (`lib/mailer.js`, Gmail SMTP from environment variables — see `.env.example`); when mail is not configured, requests record an honest `not_configured` status and the manager Settings screen says reset codes cannot be sent. Service-worker cache: `residine-shell-v9`. The suite stands at 100 tests passing, 0 skipped.

**Wave 11:** Performance. The owner reported the live app intermittently taking 10–28 seconds on core calls; measurement (an instrumented store-call counter, `tests/measure-store-calls.js`) showed the cause was stacked sequential database round trips inside single requests — settings alone cost three store calls and was re-resolved per order bundle. The API now runs every request against a request-scoped memoizing store (`lib/request-store.js`): identical reads within one request reach the database at most once, writes invalidate that table's cached reads (so code always sees its own changes), and nothing is cached across requests — a manager's settings change still takes effect on the very next request. The floor view and the manager dashboard batch their joins (one list per table, grouped in memory) instead of a full order bundle per order. Measured store calls per route, before → after: order send 32 → 23, floor view 29 → 7, manager dashboard 10 → 8, sign-in 6 → 6 on the demo store and 5 on a fresh store (already minimal; now locked in), `/me` 2 → 2 (already account-only). Per-route budgets are asserted in the test suite, so a future wave that re-stacks round trips fails CI on purpose. In the browser, sign-in and the first screens no longer chain their fetches serially (settings and session load in parallel; each screen renders as its own data lands), and the sign-in and Send buttons show a disabled in-flight state while their request is outstanding — an order still counts only on server confirmation. No schema change. Service-worker cache: `residine-shell-v10`. The suite stands at 107 tests passing, 0 skipped.

## Folder

```
residine-standalone/
  README.md          (this file)
  public/            (tablet-first frontend: server, kitchen, manager views; viewkit.js shared render helpers; img/ original illustrations)
  lib/               (API application, dietary rules, auth, order flow, stores, demo seed)
  netlify/functions/ (API entry point)
  supabase/          (schema.sql with explicit service_role grants)
  tests/             (node:test suite — run `npm test`)
  docs/              (PROJECT_CHARTER.md, SCOPE.md, ARCHITECTURE.md)
```

Run locally: `npm test` for the suite; the API handler runs against the in-memory demo store when `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` are not set. Demo logins (fictional): manager / demo-manager · ava or ben / demo-server · kitchen / demo-kitchen · kiosk / demo-kiosk (self-ordering device account).

## Deploy steps (owner accounts, in order)

1. **GitHub:** create the repository and push this folder (owner approval tap on the push).
2. **Supabase:** create the ResiDine project, run `supabase/schema.sql` in the SQL Editor, copy the project URL and service-role key. The schema file is cumulative and additive — re-running it over an existing ResiDine database safely applies later waves' columns (Wave 7 adds `facility_settings.login_attempts` and `facility_settings.features`).
3. **Netlify:** create the site from the repository, set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as environment variables (never in code), deploy, then verify sign-in, ordering, and the kitchen display on the live URL.
4. **Password-reset email (Wave 10):** create a Gmail App Password for the sending account (Google Account → Security → 2-Step Verification → App passwords), then set `SMTP_USER` (the Gmail address) and `SMTP_PASS` (the App Password) as Netlify environment variables — `SMTP_HOST`, `SMTP_PORT`, and `MAIL_FROM` are optional (defaults: smtp.gmail.com, 465, the SMTP_USER address). Redeploy and confirm the manager Settings screen no longer shows the "email sending is not configured" notice.

## Traceability

Work follows the project chain: Smartsheet task → Jira ticket → GitHub commit → test evidence. Tickets RD-101…RD-117 are seeded in the plan (§9.3).
