# ResiDine: A Senior Living Dining Ordering Platform

**Project Charter**

Tope Badejo

Project Manager

December 29, 2026

*Document standard: This charter follows APA Style, 7th edition, formatting, including in-text citations and a References section (American Psychological Association [APA], 2020). The document font is Times New Roman, per the project documentation standard.*

---

## Purpose

ResiDine exists to fix a gap in senior living dining: in many communities, meal orders are still written on paper at the table and re-entered later at a shared desk computer before they reach the kitchen. The benchmark software products in this category (FullCount, n.d.; MealSuite, n.d.) serve large operators, and the paper workflow remains the daily reality in the communities this project is designed around. ResiDine closes that gap with a tablet-first ordering system built and owned by the project: servers take each resident's order once, at the table, and send it directly to the kitchen.

## Problem Statement

The paper workflow creates three recurring harms. First, delay: an order reaches the kitchen only after a server walks it to a desk and re-types it. Second, error: every re-entry is a chance to transpose a seat, an item, or a special instruction. Third, dietary risk: a resident's allergy, diet type, or texture requirement lives in a separate record from the paper pad, so nothing stops a conflicting item from being written down and served.

## Objectives

1. Replace the paper pad and desk re-entry with a single at-table entry and one-tap send for tables of any size — a table of one, two, or four, or a party table from five seats upward with no maximum — seat by seat.
2. Enforce each resident's recorded dietary profile at the moment of ordering, with hard stops — not warnings alone — and a manager override that is always recorded.
3. Give the kitchen a live display with a visible status flow (Sent → Preparing → Ready → Served), ticket age escalation, and recall, following the interaction standards of restaurant-grade kitchen display systems (Square, n.d.; Toast, n.d.).
4. Give managers one backend for residents, dietary profiles, menus, staff accounts, the daily roster, and reports computed from real order rows.

## Scope Summary

Wave 1 delivers the complete core loop: staff accounts and role-based access (server, kitchen, manager); the resident directory with lookup by first name, last name, or apartment number; dietary profiles with hard-stop enforcement; menu management by meal period and category, including beverages, alcohol, and dessert; the table builder and per-seat order entry with favorites and quick-repeat; the kitchen display and load view; the daily roster; and core manager reports, including a missed-meal check and the dietary override log. Waves 2–6, built on December 29, 2026 at the project owner's direction to complete the full program, add meal plans with declining balances, pre-ordering with manager review, coursing and split checks, resident self-ordering with a family menu page and voice assistance, resident photos with recorded consent, in-room delivery orders, a Spanish staff-screen toggle, handover notes, nutrition summaries, station routing, printed tickets, multi-venue support, and a billing export. The one deliberate exception is a live EHR/ADT connection: it remains an honestly labeled interface placeholder until a real facility partner and its own compliance review exist (see the build plan, §6).

## Stakeholders

| Stakeholder | Interest |
|---|---|
| Project manager (Tope Badejo) | Delivery, scope, quality, and the benchmark standard |
| Servers (end users) | Fast, large-target, at-table ordering that never loses an order |
| Kitchen staff (end users) | Clear tickets, allergen visibility, honest ticket ages |
| Dining managers (end users) | Accurate resident and dietary records, roster control, trustworthy reports |
| Residents (served by the system) | Correct plates, dietary safety, being known by name and preference |

## Success Criteria

- A server can build a party of six seat by seat and send the whole order in one action, and the ticket appears on the kitchen display immediately.
- A deliberate allergy conflict is stopped before sending; a manager override, when used, appears in the audit log and the override report.
- The full automated test suite passes, and the end-to-end flow is verified on the live deployment before Wave 1 is reported done.
- No real facility data is present anywhere in the system; demonstration data is fictional and labeled as demo.

## Constraints and Honest Limits

ResiDine records and enforces the dietary information a dining team documents; it does not create or interpret diet orders and is not a medical device. Alcohol is a menu category governed by a facility policy flag and per-resident flags; service itself remains governed by the facility's own policies and applicable law. An order is shown as Sent only after server confirmation. These limits are stated in full in the build plan (§7).

## References

American Psychological Association. (2020). *Publication manual of the American Psychological Association* (7th ed.). https://doi.org/10.1037/0000165-000

FullCount. (n.d.). *Senior living POS: Point of sale software built for resident care*. https://www.fullcount.net/landing/senior-living-pos

MealSuite. (n.d.). *Point of sale: Senior living POS software*. https://www.mealsuite.com/senior-living-pos-point-of-sale-software

Square. (n.d.). *Square KDS* [Mobile app]. Google Play. https://play.google.com/store/apps/details?id=com.squareup.rst.kds

Toast. (n.d.). *Kitchen display systems (KDS)*. https://pos.toasttab.com/hardware/kitchen-display-system
