# ResiDine (working name)

A senior living dining ordering platform. Servers take resident meal orders on an iPad at the table — resident lookup by name or apartment number, tables of one, two, or four and party tables from five seats upward with no maximum — seats are added one by one for as long as the server keeps adding, orders across breakfast, lunch, dinner, beverages, alcohol, and dessert — and send the whole order to the kitchen with one tap, replacing the paper-pad-and-desk-computer workflow still used in communities like the example setting in the plan.

**Project Manager:** Tope Badejo
**Status:** Waves 1–6 built locally (December 29, 2026) — full codebase with automated tests passing (50/50, 0 skipped). Wave 6's live EHR connection is deliberately not built: only the honest interface layer and status reporting exist (see "Wave 6" below). Not yet deployed: GitHub repository, Supabase project, and Netlify site are the remaining owner-account steps (see "Deploy steps" below).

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

**Backlog items built in the same pass:** resident photo on the profile with recorded consent (B-05; manager-only upload, see the photo-handling note in `docs/ARCHITECTURE.md`), in-room/tray delivery order type with its own delivery status flow (B-06), Spanish staff-screen toggle (B-08; static screen text), end-of-shift handover notes (B-09), nutrition summaries from facility-entered values only, kitchen station routing filters, a printed ticket fallback, and multi-venue support (dining room, bistro, café, in-room). Wave 1 backlog: guest seats (B-01), kitchen 86 board (B-02), missed-meal alert (B-03), birthday/anniversary flags (B-04), preference notes (B-07).

## Folder

```
residine-standalone/
  README.md          (this file)
  public/            (tablet-first frontend: server, kitchen, manager views)
  lib/               (API application, dietary rules, auth, order flow, stores, demo seed)
  netlify/functions/ (API entry point)
  supabase/          (schema.sql with explicit service_role grants)
  tests/             (node:test suite — run `npm test`)
  docs/              (PROJECT_CHARTER.md, SCOPE.md, ARCHITECTURE.md)
```

Run locally: `npm test` for the suite; the API handler runs against the in-memory demo store when `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` are not set. Demo logins (fictional): manager / demo-manager · ava or ben / demo-server · kitchen / demo-kitchen · kiosk / demo-kiosk (self-ordering device account).

## Deploy steps (owner accounts, in order)

1. **GitHub:** create the repository and push this folder (owner approval tap on the push).
2. **Supabase:** create the ResiDine project, run `supabase/schema.sql` in the SQL Editor, copy the project URL and service-role key.
3. **Netlify:** create the site from the repository, set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as environment variables (never in code), deploy, then verify sign-in, ordering, and the kitchen display on the live URL.

## Traceability

Work follows the project chain: Smartsheet task → Jira ticket → GitHub commit → test evidence. Tickets RD-101…RD-116 are seeded in the plan (§9.3).
