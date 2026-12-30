# ResiDine

**Scope Statement — Waves 1–7**

Tope Badejo

Project Manager

December 29, 2026

*Document standard: APA Style, 7th edition (American Psychological Association [APA], 2020); Times New Roman, per the project documentation standard.*

---

## In Scope — Wave 1

**Accounts and access (RD-101).** Individual staff accounts created by a manager; scrypt-hashed passwords; server-side sessions in HTTP-only cookies; login lockout after a manager-configured number of failed attempts (3–10, default five; the lock lasts 15 minutes — see Wave 7); roles — server, kitchen, manager — enforced on every API call; the first manager account is created through a one-time setup that closes permanently once any account exists.

**Resident directory and dietary profiles (RD-102).** Residents with apartment number, care notes, preference notes, and birthday/anniversary dates; lookup by first name, last name, or apartment number; one dietary profile per resident (diet type, texture, allergies, alcohol permission); celebration badges on the resident's day; all dietary changes audit-logged.

**Menu management (RD-103).** Items by meal period (breakfast, lunch, dinner) and category (entrée, starter, side, beverage, alcohol, dessert), with allergen tags, nutrition flags, texture, and station (kitchen/bar); availability and an 86 (sold-out) flag that kitchen and manager can both work mid-service; alcohol gated by a facility policy flag and per-resident flags.

**Ordering loop (RD-104, RD-105).** Table builder for tables of one, two, or four and party tables from five seats upward with no maximum, seat by seat, each seat a resident or a flagged guest seat; per-seat order entry with quantities, modifiers, and special instructions; resident favorites ("the usual") and quick-repeat from the resident's own last order; dietary hard-stops evaluated server-side against every seat's resident before an order can be sent, with a manager-override path that requires manager credentials at send time and writes an audit row; one-tap Send for the whole party; an order containing an item that has been 86'd is stopped with a plain-words message.

**Kitchen and status (RD-106).** Real-time ticket list, oldest first, with per-seat items, allergen highlighting, manager-override badges, and ticket age color escalation (fresh under 10 minutes, aging 10–20, late over 20); status flow Sent → Preparing → Ready → Served with role-checked transitions; ticket recall for corrections; a kitchen load view (open tickets by status and average prep time) computed from live order rows.

**Roster and reports (RD-107).** Daily roster by meal period; manager reports computed from real rows — orders by meal period, by server, and items by resident; average send-to-ready time; the dietary override log; and a missed-meal check listing residents with no order in a selected meal period so staff can check on them.

**Platform.** Static tablet-first frontend; Netlify Functions JSON API; Supabase Postgres in production (in-memory store with demo seed data for local runs); service worker caching the app shell only — order submission always requires a live server confirmation; demo seed data labeled "Demo" in the interface.

## In Scope — Waves 2–6 (built December 29, 2026)

**Meal plans (RD-109, Wave 2).** Plan definitions in three types — credits (integer cents), meals, and points — with a period allowance and a manager-configured overage policy (allow or block); one declining-balance account per resident; item-level eligibility enforced at ordering time in the same server-side send path as the dietary hard stops (an ineligible item, or an overage under a block policy, stops the order; a manager override is possible and audit-logged); balances visible at resident lookup and at order entry; a charge ledger recording charges, overages, adjustments, period resets, and refunds (a cancelled order's charges are refunded exactly once).

**Pre-ordering (RD-110, Wave 3).** Advance meal selection for a future date and meal period, per resident, with the review statuses open, pending review, approved, needs adjustment, and no service requested; only a manager can review; only an approved pre-order can be released to the kitchen, and release re-checks dietary records and plan eligibility because they may have changed since approval. Dietary hard stops apply at creation and at edit, with the same manager-override path as live orders.

**Coursing and split checks (RD-111, Wave 4).** Each order item carries a course; course 1 fires on send and later courses start held until the kitchen or a manager fires them. Split checks group an order into one check per resident and one check per guest seat, priced from the send-time price snapshot; each check settles separately by plan, card, cash, or room charge, and a guest check can never be charged to a resident's plan.

**Self-ordering, family menu, and voice (RD-112, RD-113, Wave 5).** Resident self-ordering in kiosk mode (dining room) and in-room mode, through a dedicated kiosk staff account whose only ordering route is the self-order endpoint; the dietary hard stops and plan eligibility apply identically, and there is no override on this channel — a blocked item produces a plain-words message asking the resident to ask a staff member for help. A public family-facing menu page exposes menu data only (dishes, allergens, facility-entered nutrition) and no resident, order, or staff data. Voice-assisted ordering is an accelerator on the server touch flow — speech can dictate a special-instruction note or trigger "the usual"/quick-repeat where the browser provides speech recognition — and never replaces the visual dietary check or the server-side enforcement.

**Backlog build-out (RD-114, RD-115).** Resident photo on the profile (B-05) under the photo-handling and consent rules in the architecture document; in-room/tray delivery order type (B-06) with its own status flow (Ready → Out for Delivery → Delivered; in-room orders never use "served"); Spanish toggle for staff screens (B-08; static screen text only — database content stays as entered); end-of-shift handover notes (B-09); nutrition summaries computed only from facility-entered menu values, labeled as facility-entered, with partial totals flagged when an item has no values; station routing (station field on menu items — kitchen, grill, salad, bar, dessert — with a station filter on the kitchen display); a printed ticket fallback (print-friendly ticket view); and multi-venue support (venue on every table — dining room, bistro, café, in-room — with venue filtering on the kitchen display).

**Integrations (RD-116, Wave 6).** Billing/accounting export: a CSV of orders and charges generated from manager reports. EHR/ADT integration: an interface layer and status report only — the status is "not connected," and a live connection is out of scope until a real facility partner provides interface credentials and a data agreement and a separate compliance review is completed. No EHR behavior is simulated.

## In Scope — Wave 7 (built December 29, 2026)

**Interface, dashboard, menu board, plugins, and sign-in settings (RD-117).** A token-based design system across all screens (design tokens, gradients, an inline-SVG icon set for the main actions, larger tablet touch targets, transitions), a branded sign-in screen, and kitchen-display polish (clearer ticket-age escalation and a color chip per station). A manager home dashboard whose tiles — orders today by status, covers served, average send-to-ready, and open alerts (dietary overrides today, currently locked staff accounts, residents with no order yet today) — are computed from the day's real rows. A read-only dining-room menu board (`/board.html`, backed by `GET /public/menu-board`) showing today's menu by meal period with auto-refresh, carrying menu data only under the same privacy rule as the family menu page. A manager **Features & Plugins** panel covering the eight optional modules that exist in the application — voice-assisted ordering, the Spanish toggle, nutrition summaries, kitchen station routing, in-room delivery, resident self-ordering, the menu board, and printed tickets — with each module's on/off state stored in facility settings and honored wherever the module appears: modules visible to the server are refused by the API when off (self-orders answer 403, the menu board route 404, in-room orders 403, the station filter is ignored, nutrition values are withheld from responses), and interface modules lose their on-screen controls. A manager-controlled **failed-login attempts** setting (a whole number from 3 to 10, default 5; the 15-minute lockout length is displayed alongside it) stored in facility settings and read by the login route on every attempt, so a change takes effect without a restart; only a manager can change it. A print-styled kitchen ticket: allergen banner first, items grouped by station, course and seat on every line.

## In Scope — Wave 8 (built December 29, 2026)

**Design upgrade: benchmarked screen by screen (RD-118).** A front-end transformation that takes each screen to the category benchmark's presentation standard, using design patterns only (layout, hierarchy, color, typography scale, density, component shapes) from the vendors' public presentation — no branding, copy, or imagery copied; all artwork is original (drawn SVG category art; four illustrations generated for this project and bundled locally under `public/img/`). Split-screen sign-in (brand hero beside the form). A visual dining-room **floor view** as the server home centerpiece: every table a live state card (free, ordering, sent, preparing, ready, served) with seats, server, and age, grouped by venue, with a list-view toggle; tapping a free table starts its party and tapping an occupied table opens its order. Resident search results as **profile cards** (initial avatar, apartment, warning-color allergy badges, plan balance, "the usual" visible). Order entry rebuilt around a category rail, visual menu item cards, a per-seat rail with item counts, and a running ticket panel with a ticket total; dietary conflicts surface as a full-width banner while the order is built, as a client-side mirror of the server rules — the server-side hard stop at Send remains the only enforcement. The kitchen display becomes a dark control room with oversized ages and station lanes. Manager home gains real-data charts (status donut and bars computed from the dashboard endpoint's actual counts). Menu management groups items by meal period as visual cards. The menu board becomes a full-screen presentation with per-period illustrations and a spotlighted now-serving period. Motion is subtle and disabled under `prefers-reduced-motion`. One additive API change supports the floor view: order bundles carry `table_id`, and `GET /orders?scope=floor` serves light room-wide rows with no resident names and no item detail. The database schema is unchanged.

## Out of Scope

- A live EHR/ADT connection (see above; partner-dependent).
- Card payment processing itself (settlements are recorded; processing belongs to the facility's own payment provider).
- Any real facility's data, in any form.

## Acceptance

Each wave is accepted when the automated suite passes in full for its scope and, after deployment, its flows are verified on the live system. The combined suite at the Wave 7 build stands at 70 tests passing, 0 skipped, covering the Wave 1 end-to-end flow (manager creates a server → server signs in → lookup by apartment → party of six → deliberate allergy conflict stopped → manager override recorded → Send → kitchen advances to Ready → server marks Served → figures appear in the report) plus plan deduction, overage blocking, cancellation refunds, the pre-order lifecycle through release, coursing, split-check settlement, self-order hard stops, the in-room delivery flow, photo consent rules, handover notes, station/venue filters, and the CSV export and EHR status honesty checks. The Wave 7 additions cover the feature-state defaults and validation, the features board's manager-only access, the login-attempt threshold locking on the configured attempt and taking effect without a restart, the menu board's menu-only payload and its 404 when the module is off, the self-order and in-room refusals when their modules are off, the station filter being ignored when routing is off, nutrition values being withheld when that module is off, and the manager dashboard's real figures.

## References

American Psychological Association. (2020). *Publication manual of the American Psychological Association* (7th ed.). https://doi.org/10.1037/0000165-000
