-- ResiDine — Supabase Postgres schema (Wave 1)
-- Run this in the Supabase SQL Editor for the ResiDine project.
-- Standing lesson from the Northbridge build: tables created through the
-- SQL Editor need explicit grants to service_role, included at the bottom.

create table if not exists facility_settings (
  id text primary key,
  facility_name text not null default 'Dining Room',
  alcohol_enabled boolean not null default true,
  demo_data boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists staff_accounts (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  login_name text not null unique,
  password_hash text not null,
  role text not null check (role in ('server','kitchen','manager')),
  active boolean not null default true,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references staff_accounts(id),
  token_hash text not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists sessions_token_idx on sessions(token_hash);

create table if not exists residents (
  id uuid primary key default gen_random_uuid(),
  first_name text not null,
  last_name text not null,
  apartment_number text not null,
  care_notes text not null default '',
  preference_notes text not null default '',
  birth_date date,
  anniversary_date date,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists residents_name_idx on residents(last_name, first_name);
create index if not exists residents_apt_idx on residents(apartment_number);

create table if not exists resident_dietary (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid not null unique references residents(id),
  diet_type text not null default 'regular',
  texture text not null default 'regular',
  allergies text[] not null default '{}',
  other_restrictions text not null default '',
  alcohol_allowed boolean not null default true,
  updated_by uuid references staff_accounts(id),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists resident_favorites (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid not null references residents(id),
  menu_item_id uuid not null,
  source text not null default 'manual',
  sort_order int not null default 99,
  created_at timestamptz not null default now()
);

create table if not exists menu_items (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  meal_period text not null check (meal_period in ('breakfast','lunch','dinner')),
  category text not null check (category in ('entrée','starter','side','beverage','alcohol','dessert')),
  allergen_tags text[] not null default '{}',
  nutrition_flags text[] not null default '{}',
  texture text not null default 'regular',
  station text not null default 'kitchen' check (station in ('kitchen','bar')),
  available boolean not null default true,
  is_86d boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists dining_tables (
  id uuid primary key default gen_random_uuid(),
  label text not null,
  seats_max int not null default 12 check (seats_max >= 1),
  created_at timestamptz not null default now()
);

create table if not exists parties (
  id uuid primary key default gen_random_uuid(),
  table_id uuid not null references dining_tables(id),
  server_id uuid not null references staff_accounts(id),
  meal_period text not null check (meal_period in ('breakfast','lunch','dinner')),
  status text not null default 'open' check (status in ('open','sent','closed')),
  created_at timestamptz not null default now()
);

create table if not exists party_seats (
  id uuid primary key default gen_random_uuid(),
  party_id uuid not null references parties(id),
  seat_number int not null check (seat_number >= 1),
  resident_id uuid references residents(id),
  guest_label text,
  created_at timestamptz not null default now(),
  unique (party_id, seat_number)
);

create table if not exists orders (
  id uuid primary key default gen_random_uuid(),
  party_id uuid not null references parties(id),
  server_id uuid not null references staff_accounts(id),
  status text not null default 'sent' check (status in ('sent','preparing','ready','served','cancelled')),
  sent_at timestamptz not null default now(),
  status_history jsonb not null default '[]',
  created_at timestamptz not null default now()
);
create index if not exists orders_status_idx on orders(status);

create table if not exists order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders(id),
  seat_id uuid not null references party_seats(id),
  menu_item_id uuid not null,
  quantity int not null default 1,
  modifiers text not null default '',
  special_instructions text not null default '',
  dietary_override boolean not null default false,
  override_by uuid references staff_accounts(id),
  created_at timestamptz not null default now()
);

create table if not exists shifts (
  id uuid primary key default gen_random_uuid(),
  service_date date not null,
  meal_period text not null check (meal_period in ('breakfast','lunch','dinner')),
  staff_id uuid not null references staff_accounts(id),
  role_on_shift text not null default 'server',
  created_at timestamptz not null default now()
);
create index if not exists shifts_date_idx on shifts(service_date);

create table if not exists audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_staff_id uuid references staff_accounts(id),
  action text not null,
  entity text not null,
  entity_id text,
  detail text not null default '',
  created_at timestamptz not null default now()
);

-- Link favorites to menu items now that both tables exist.
alter table resident_favorites
  drop constraint if exists resident_favorites_item_fk;
alter table resident_favorites
  add constraint resident_favorites_item_fk foreign key (menu_item_id) references menu_items(id);
alter table order_items
  drop constraint if exists order_items_item_fk;
alter table order_items
  add constraint order_items_item_fk foreign key (menu_item_id) references menu_items(id);

-- Facility settings singleton row.
insert into facility_settings (id, facility_name, alcohol_enabled, demo_data)
values ('facility', 'Dining Room', true, false)
on conflict (id) do nothing;

-- =====================================================================
-- Waves 2–6 additions (additive; safe to run after the Wave 1 schema)
-- =====================================================================

-- Wave 2 / nutrition / station routing: new menu item columns.
alter table menu_items add column if not exists price_cents int not null default 0;
alter table menu_items add column if not exists plan_cost_units int not null default 1;
alter table menu_items add column if not exists plan_eligible boolean not null default true;
alter table menu_items add column if not exists nutrition jsonb not null default '{}';
alter table menu_items drop constraint if exists menu_items_station_check;
alter table menu_items add constraint menu_items_station_check
  check (station in ('kitchen','bar','grill','salad','dessert'));

-- Multi-venue support: each physical table sits in one venue.
alter table dining_tables add column if not exists venue text not null default 'dining_room'
  check (venue in ('dining_room','bistro','cafe','in_room'));

-- B-05: resident photo (data URL) with recorded consent.
alter table residents add column if not exists photo_data_url text;
alter table residents add column if not exists photo_consent boolean not null default false;
alter table residents add column if not exists photo_uploaded_by uuid references staff_accounts(id);
alter table residents add column if not exists photo_uploaded_at timestamptz;

-- B-06: in-room orders carry their own delivery status flow.
alter table orders add column if not exists order_type text not null default 'dine_in'
  check (order_type in ('dine_in','in_room'));
alter table orders drop constraint if exists orders_status_check;
alter table orders add constraint orders_status_check
  check (status in ('sent','preparing','ready','served','out_for_delivery','delivered','cancelled'));

-- Wave 4: coursing + price/plan snapshots on order items.
alter table order_items add column if not exists course int not null default 1;
alter table order_items add column if not exists course_status text not null default 'fired'
  check (course_status in ('held','fired'));
alter table order_items add column if not exists price_cents int not null default 0;
alter table order_items add column if not exists plan_charge_units int not null default 0;

-- Wave 5: the self-order kiosk device role.
alter table staff_accounts drop constraint if exists staff_accounts_role_check;
alter table staff_accounts add constraint staff_accounts_role_check
  check (role in ('server','kitchen','manager','kiosk'));

-- Wave 2: meal plans, resident accounts, and the charge ledger.
create table if not exists meal_plans (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  plan_type text not null check (plan_type in ('credits','meals','points')),
  period_allowance int not null default 0,
  overage_policy text not null default 'allow' check (overage_policy in ('allow','block')),
  overage_charge_cents int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists resident_plan_accounts (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid not null unique references residents(id),
  plan_id uuid not null references meal_plans(id),
  balance int not null default 0,
  period_label text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists plan_transactions (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid not null references residents(id),
  account_id uuid not null references resident_plan_accounts(id),
  plan_id uuid not null references meal_plans(id),
  order_id uuid references orders(id),
  kind text not null check (kind in ('charge','overage','adjustment','reset','refund')),
  amount_units int not null default 0,
  balance_after int not null default 0,
  note text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists plan_tx_resident_idx on plan_transactions(resident_id);
create index if not exists plan_tx_order_idx on plan_transactions(order_id);

-- Wave 3: pre-orders with manager review before the kitchen.
create table if not exists preorders (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid not null references residents(id),
  service_date date not null,
  meal_period text not null check (meal_period in ('breakfast','lunch','dinner')),
  table_id uuid references dining_tables(id),
  status text not null default 'open'
    check (status in ('open','pending_review','approved','needs_adjustment','no_service','released')),
  created_by uuid not null references staff_accounts(id),
  reviewed_by uuid references staff_accounts(id),
  review_note text not null default '',
  released_order_id uuid references orders(id),
  created_at timestamptz not null default now()
);
create index if not exists preorders_status_idx on preorders(status);
create index if not exists preorders_date_idx on preorders(service_date);

create table if not exists preorder_items (
  id uuid primary key default gen_random_uuid(),
  preorder_id uuid not null references preorders(id),
  menu_item_id uuid not null references menu_items(id),
  quantity int not null default 1,
  modifiers text not null default '',
  special_instructions text not null default '',
  course int not null default 1,
  created_at timestamptz not null default now()
);

-- Wave 4: split-check settlements.
create table if not exists check_payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders(id),
  check_key text not null,
  label text not null default '',
  kind text not null check (kind in ('resident','guest')),
  resident_id uuid references residents(id),
  amount_cents int not null default 0,
  method text check (method in ('plan','card','cash','room_charge')),
  status text not null default 'open' check (status in ('open','settled')),
  settled_by uuid references staff_accounts(id),
  settled_at timestamptz,
  created_at timestamptz not null default now(),
  unique (order_id, check_key)
);

-- B-09: end-of-shift handover notes.
create table if not exists handover_notes (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references staff_accounts(id),
  service_date date not null,
  meal_period text,
  note text not null,
  created_at timestamptz not null default now()
);
create index if not exists handover_date_idx on handover_notes(service_date);

-- =====================================================================
-- Wave 7 additions (additive; safe to run after the Waves 1–6 schema)
-- =====================================================================

-- Login lockout threshold is a facility setting (manager-chosen 3–10,
-- default 5), read by the API on every login attempt.
alter table facility_settings add column if not exists login_attempts int not null default 5;

-- Features & Plugins states (Wave 7): a JSON object keyed by module id
-- (see lib/features.js). Absent key = module on; the API expands the
-- stored object into the full effective state on every read.
alter table facility_settings add column if not exists features jsonb not null default '{}'::jsonb;

-- Grants: the API connects as service_role (Northbridge lesson — explicit
-- grants are required for tables created via the SQL Editor).
grant all privileges on facility_settings to service_role;
grant all privileges on staff_accounts to service_role;
grant all privileges on sessions to service_role;
grant all privileges on residents to service_role;
grant all privileges on resident_dietary to service_role;
grant all privileges on resident_favorites to service_role;
grant all privileges on menu_items to service_role;
grant all privileges on dining_tables to service_role;
grant all privileges on parties to service_role;
grant all privileges on party_seats to service_role;
grant all privileges on orders to service_role;
grant all privileges on order_items to service_role;
grant all privileges on shifts to service_role;
grant all privileges on audit_log to service_role;
grant all privileges on meal_plans to service_role;
grant all privileges on resident_plan_accounts to service_role;
grant all privileges on plan_transactions to service_role;
grant all privileges on preorders to service_role;
grant all privileges on preorder_items to service_role;
grant all privileges on check_payments to service_role;
grant all privileges on handover_notes to service_role;

-- =====================================================================
-- Wave 9 additions (additive; safe to run after the Waves 1–7 schema)
-- =====================================================================

-- Demo-data loads: one row per load, holding the manifest of record
-- ids the load inserted (post-remap, so these are the real database
-- ids). "Remove demo data" deletes exactly these ids; the API derives
-- "demo data present" from these records, never from a flag alone.
create table if not exists demo_loads (
  id uuid primary key default gen_random_uuid(),
  manifest jsonb not null default '{}'::jsonb,
  loaded_by uuid references staff_accounts(id),
  created_at timestamptz not null default now()
);

-- Menu cycles: a named rotation of length_weeks weeks starting on
-- start_date. At most one cycle is active at a time (the API enforces
-- this). Slots assign menu items to a day of the cycle + meal period.
create table if not exists menu_cycles (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  length_weeks int not null check (length_weeks between 1 and 6),
  start_date date not null,
  active boolean not null default false,
  created_by uuid references staff_accounts(id),
  created_at timestamptz not null default now()
);
create table if not exists menu_cycle_slots (
  id uuid primary key default gen_random_uuid(),
  cycle_id uuid not null references menu_cycles(id) on delete cascade,
  day_index int not null check (day_index >= 0),
  meal_period text not null check (meal_period in ('breakfast','lunch','dinner')),
  menu_item_id uuid not null references menu_items(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (cycle_id, day_index, meal_period, menu_item_id)
);
create index if not exists menu_cycle_slots_cycle_idx on menu_cycle_slots(cycle_id);

-- Resident meal feedback: one rating per completed order.
create table if not exists order_feedback (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references orders(id) on delete cascade,
  resident_id uuid references residents(id),
  rating int not null check (rating between 1 and 5),
  comment text not null default '',
  meal_period text,
  created_by uuid references staff_accounts(id),
  created_at timestamptz not null default now()
);
create index if not exists order_feedback_period_idx on order_feedback(meal_period);

grant all privileges on demo_loads to service_role;
grant all privileges on menu_cycles to service_role;
grant all privileges on menu_cycle_slots to service_role;
grant all privileges on order_feedback to service_role;

-- =====================================================================
-- Wave 10 additions (additive; safe to run after the Waves 1–9 schema)
-- =====================================================================

-- Staff email: the address password-reset codes are sent to. Nullable —
-- accounts created before Wave 10 (or without an email) simply cannot
-- use the emailed-code reset until a manager adds one.
alter table staff_accounts add column if not exists email text;

-- Password resets: one row per issued code. Only the SHA-256 hash of
-- the code is stored, never the code itself. A row is "active" while
-- used_at is null and expires_at is in the future; attempts counts
-- wrong confirmations (the code burns at 5). delivery_status records
-- honestly whether the email actually went out: sent, not_configured
-- (no SMTP credentials in the environment), or failed.
create table if not exists password_resets (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references staff_accounts(id),
  code_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  used_at timestamptz,
  request_ip text,
  delivery_status text not null default 'sent',
  created_at timestamptz not null default now()
);
create index if not exists password_resets_staff_idx on password_resets(staff_id);

grant all privileges on password_resets to service_role;

-- =====================================================================
-- Wave 15 additions (additive; safe to run after the Waves 1–10 schema)
-- PARENT: run this block in the Supabase SQL Editor before deploying
-- the Wave 15 code. Everything is idempotent (if not exists / drop +
-- re-add constraint), matching the earlier waves' pattern.
-- =====================================================================

-- Account & security center: the authenticator secret lives on the
-- account row (nullable; set at enrollment, cleared on disable or
-- manager reset). Only the fact that 2FA is on (totp_enabled) ever
-- leaves the API — the secret itself is never returned.
alter table staff_accounts add column if not exists totp_secret text;
alter table staff_accounts add column if not exists totp_enabled boolean not null default false;

-- The protected owner account: the first manager created at setup.
-- No other account — including other managers — can change the
-- owner's password, email, or two-factor settings, and the owner's
-- own password change requires a second factor (API-enforced).
alter table staff_accounts add column if not exists is_owner boolean not null default false;

-- The demo visitor role: a single read-only login the owner can
-- share in public for exploration. The API refuses every mutation
-- for this role.
alter table staff_accounts drop constraint if exists staff_accounts_role_check;
alter table staff_accounts add constraint staff_accounts_role_check
  check (role in ('server','kitchen','manager','kiosk','demo'));

-- The password policy: minimum length for every new password
-- (manager-set 8–20, default 8), enforced by the API at setup, staff
-- creation, emailed-code reset, and change-my-password.
alter table facility_settings add column if not exists password_min_length int not null default 8;

-- Two-factor login challenges: one row per pending challenge. Only
-- the SHA-256 hash of the challenge token is stored; a row is live
-- while used_at is null and expires_at (5 minutes out) is ahead.
-- attempts counts wrong codes; the challenge burns at 5.
create table if not exists login_challenges (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references staff_accounts(id) on delete cascade,
  token_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists login_challenges_staff_idx on login_challenges(staff_id);
create index if not exists login_challenges_token_idx on login_challenges(token_hash);

-- Recovery codes: ten per enrollment, single-use. Only the SHA-256
-- hash of the normalized code is stored; used_at marks the one use.
create table if not exists totp_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references staff_accounts(id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists totp_recovery_codes_staff_idx on totp_recovery_codes(staff_id);

-- Code purposes: password_resets now also carries the owner
-- account's password-change confirmation codes, distinguished by
-- purpose so the two flows never consume each other's codes.
-- Existing rows are password resets.
alter table password_resets add column if not exists purpose text not null default 'password_reset';

grant all privileges on login_challenges to service_role;
grant all privileges on totp_recovery_codes to service_role;

-- =====================================================================
-- Phase 1 (January 2027) — ADDITIVE ONLY. New columns with defaults;
-- no drops, no renames, no data changes. Safe to run on the live
-- project: existing rows gain the defaults below.
-- =====================================================================

-- RD-133: the full dietary form — per-allergen severity details,
-- liquid thickness (structured for the Phase 2 IDDSI mapping),
-- fluid limits, and dislikes, beside the existing restrictions note.
alter table resident_dietary add column if not exists allergy_details jsonb not null default '[]'::jsonb;
alter table resident_dietary add column if not exists liquid_thickness text not null default '';
alter table resident_dietary add column if not exists fluid_limit text not null default '';
alter table resident_dietary add column if not exists dislikes text not null default '';

-- RD-130: table manager — shape and floor-plan position (the
-- drag-drop floor plan itself is Phase 3; the fields land now).
alter table dining_tables add column if not exists shape text not null default 'rectangle';
alter table dining_tables add column if not exists pos_x int;
alter table dining_tables add column if not exists pos_y int;

-- RD-140: facility time zone + meal hours for displayed times and
-- the missed-meal cutoff. Null = the defaults in lib/facility-time.js.
alter table facility_settings add column if not exists timezone text;
alter table facility_settings add column if not exists meal_hours jsonb;

-- The Phase 1 columns live on tables already granted to service_role
-- above; column-level grants are not needed for table-level grants.

-- =====================================================================
-- Phase 2 (January 2027) — Resident Safety. ADDITIVE ONLY. New
-- columns with defaults and three new tables; no drops, no renames,
-- no data changes. Safe to run on the live project: existing rows
-- gain the defaults below (in particular reviewed_at stays NULL on
-- existing dietary records — they are honestly "Not reviewed" until
-- a manager saves and thereby confirms them).
-- PARENT: run this block in the Supabase SQL Editor before deploying
-- the Phase 2 code.
-- =====================================================================

-- RD-147/RD-149: structured IDDSI levels + the reviewed marker on
-- the dietary record. reviewed_by / reviewed_at are set by the API
-- on every manager save of the dietary form (saving is confirming).
alter table resident_dietary add column if not exists iddsi_food_level int;
alter table resident_dietary add column if not exists iddsi_drink_level int;
alter table resident_dietary add column if not exists reviewed_by uuid references staff_accounts(id);
alter table resident_dietary add column if not exists reviewed_at timestamptz;

-- RD-152: the full resident profile — mobility needs and the
-- resident's usual table and seat.
alter table residents add column if not exists mobility_needs text not null default '';
alter table residents add column if not exists usual_table_id uuid references dining_tables(id);
alter table residents add column if not exists usual_seat int;

-- RD-147: a dish's IDDSI level, interpreted by its category (food
-- scale 3–7 for dishes, drink scale 0–4 for beverages/alcohol). The
-- API validates the range per category; NULL = not yet assessed.
alter table menu_items add column if not exists iddsi_level int;

-- RD-150/RD-151/RD-153: per-item safety record on order items —
-- the three-level result at send time, the caution reasons, the
-- override reason when a red was overridden, and the diet-change
-- alert flag with its detail.
alter table order_items add column if not exists safety_level text not null default 'green';
alter table order_items add column if not exists safety_notes jsonb not null default '[]'::jsonb;
alter table order_items add column if not exists override_reason text not null default '';
alter table order_items add column if not exists diet_alert text not null default '';
alter table order_items add column if not exists diet_alert_detail jsonb not null default '{}'::jsonb;

-- RD-147: manager-confirmed mappings from legacy free-text texture
-- and liquid-thickness values to IDDSI levels. A value with no row
-- here is unmapped — never guessed — and comparisons that must fall
-- back to it report a caution instead of a silent safe.
create table if not exists iddsi_mappings (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('food','liquid')),
  legacy_value text not null,
  iddsi_level int not null,
  mapped_by uuid references staff_accounts(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, legacy_value)
);

-- RD-151: the PERMANENT manager-override log. One row per blocked
-- item per override: who overrode, who asked, the resident, the
-- dish, the original (red) result with its conflicts, and the
-- typed reason. The application exposes NO route that updates or
-- deletes these rows — the log is append-only by design.
create table if not exists dietary_overrides (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references orders(id),
  preorder_id uuid references preorders(id),
  resident_id uuid references residents(id),
  resident_name text not null default '',
  menu_item_id uuid,
  item_name text not null default '',
  seat_number int,
  original_level text not null default 'red',
  conflicts jsonb not null default '[]'::jsonb,
  reason text not null,
  override_by uuid not null references staff_accounts(id),
  requested_by uuid references staff_accounts(id),
  created_at timestamptz not null default now()
);
create index if not exists dietary_overrides_created_idx on dietary_overrides(created_at);

-- RD-154: kitchen allergy confirmation — one row per order whose
-- ticket carries allergen-flagged items, recording who confirmed
-- and when. The ready transition refuses an unconfirmed allergy
-- ticket.
create table if not exists allergy_confirmations (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references orders(id),
  confirmed_by uuid not null references staff_accounts(id),
  created_at timestamptz not null default now()
);

grant all privileges on iddsi_mappings to service_role;
grant all privileges on dietary_overrides to service_role;
grant all privileges on allergy_confirmations to service_role;

-- =====================================================================
-- Phase 3 (January 2027) — Faster Service. ADDITIVE ONLY. New
-- columns with defaults, one new index; no drops, no renames, no
-- data changes. Safe to run on the live project: existing rows gain
-- the defaults below (in particular client_key stays NULL on every
-- existing order — only sends that carry a key are deduplicated).
-- PARENT: run this block in the Supabase SQL Editor before deploying
-- the Phase 3 code.
-- =====================================================================

-- RD-157: a dish's photo (data URL), with uploader and time — the
-- resident-photo pattern (B-05) applied to menu items.
alter table menu_items add column if not exists photo_data_url text;
alter table menu_items add column if not exists photo_uploaded_by uuid references staff_accounts(id);
alter table menu_items add column if not exists photo_uploaded_at timestamptz;

-- RD-158: idempotent sends. A send may carry a client-generated
-- key; the unique partial index is the database-level guarantee
-- that a retried send can never create a second order. NULL keys
-- (every historical order, and any keyless send) are unaffected.
alter table orders add column if not exists client_key text;
create unique index if not exists orders_client_key_uidx on orders (client_key) where client_key is not null;

-- RD-159: the substitution record on an order item — what dish it
-- was, when the swap happened, and who made it. The ticket prints
-- "subbed: X → Y" from these fields.
alter table order_items add column if not exists substituted_from_item_id uuid;
alter table order_items add column if not exists substituted_from_name text not null default '';
alter table order_items add column if not exists substituted_at timestamptz;
alter table order_items add column if not exists substituted_by uuid references staff_accounts(id);

-- RD-161: kitchen ticket age-warning thresholds (minutes) — when a
-- ticket turns amber, then red. Defaults are the values the kitchen
-- display has always used.
alter table facility_settings add column if not exists kitchen_warn_minutes int not null default 10;
alter table facility_settings add column if not exists kitchen_late_minutes int not null default 20;

-- The Phase 3 columns live on tables already granted to
-- service_role above; column-level grants are not needed for
-- table-level grants, and the new index needs no grant.

-- =====================================================================
-- Phase 4 (January 2027) — Residents and Families. ADDITIVE ONLY.
-- New columns with defaults and new tables; no drops, no renames,
-- no data changes. Safe to run on the live project: existing rows
-- are untouched (birth_month / birth_day stay NULL until a manager
-- records a month/day-only birthday; the full birth_date already on
-- file keeps working exactly as before).
-- PARENT: run this block in the Supabase SQL Editor before deploying
-- the Phase 4 code.
-- =====================================================================

-- RD-175: month/day-only birthdays (the celebration day without a
-- birth year). The existing birth_date remains authoritative when
-- both are present.
alter table residents add column if not exists birth_month int;
alter table residents add column if not exists birth_day int;

-- RD-170: family accounts — a SEPARATE account type from staff,
-- with the same credential standards (scrypt password hashes,
-- SHA-256-hashed session tokens, facility lockout policy). A family
-- session lives in family_sessions and can never resolve as a staff
-- session: the two cookie names and the two session tables are
-- distinct by construction.
create table if not exists family_accounts (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  full_name text not null,
  password_hash text not null,
  active boolean not null default true,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  invite_id uuid,
  created_at timestamptz not null default now()
);
create unique index if not exists family_accounts_email_uidx on family_accounts (lower(email));

create table if not exists family_sessions (
  id uuid primary key default gen_random_uuid(),
  family_account_id uuid not null references family_accounts(id),
  token_hash text not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists family_sessions_token_idx on family_sessions(token_hash);

-- RD-170: invitations. The token itself is never stored — only its
-- SHA-256 hash, exactly like a session token. Single-use, expiring,
-- revocable. SMTP is not configured, so the manager shares the
-- invite link/code in person; no email is sent by the app.
create table if not exists family_invites (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid not null references residents(id),
  family_name text not null,
  email text not null,
  token_hash text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  used_family_account_id uuid references family_accounts(id),
  revoked_at timestamptz,
  created_by uuid not null references staff_accounts(id),
  created_at timestamptz not null default now()
);
create index if not exists family_invites_token_idx on family_invites(token_hash);

-- RD-171: resident consent. A family account can see NOTHING until
-- an active consent row links it to exactly one resident. Consent
-- is recorded by the manager on the resident's behalf per facility
-- practice (the notes field says what was agreed and how);
-- revocation takes effect on the very next request.
create table if not exists family_consents (
  id uuid primary key default gen_random_uuid(),
  family_account_id uuid not null references family_accounts(id),
  resident_id uuid not null references residents(id),
  scope text not null default 'menus, guest meals, preferences, reservations',
  notes text not null default '',
  granted_by uuid not null references staff_accounts(id),
  revoked_at timestamptz,
  revoked_by uuid references staff_accounts(id),
  created_at timestamptz not null default now()
);
create index if not exists family_consents_account_idx on family_consents(family_account_id);

-- RD-173: family preferences, reviewed by staff. Approval appends
-- the text to the resident's preference_notes (and an approved
-- dish "like" becomes a favorite). Preferences can NEVER write to
-- resident_dietary — no route does, by design.
create table if not exists family_preferences (
  id uuid primary key default gen_random_uuid(),
  family_account_id uuid not null references family_accounts(id),
  resident_id uuid not null references residents(id),
  kind text not null default 'note' check (kind in ('like','dislike','note')),
  text text not null,
  menu_item_id uuid references menu_items(id),
  status text not null default 'pending' check (status in ('pending','approved','declined')),
  reviewed_by uuid references staff_accounts(id),
  review_note text not null default '',
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists family_preferences_status_idx on family_preferences(status);

-- RD-172: family guest-meal bookings. The resident's dishes are
-- safety-evaluated at booking by the same evaluator staff
-- pre-orders use; the guests' dishes ride as labeled guest items.
-- Staff approval + release turns the booking into a real order
-- through the standard order machinery (re-checked at release).
create table if not exists family_guest_meals (
  id uuid primary key default gen_random_uuid(),
  family_account_id uuid not null references family_accounts(id),
  resident_id uuid not null references residents(id),
  service_date date not null,
  meal_period text not null check (meal_period in ('breakfast','lunch','dinner')),
  table_id uuid references dining_tables(id),
  guest_name text not null default '',
  guest_count int not null default 1,
  resident_items jsonb not null default '[]'::jsonb,
  guest_items jsonb not null default '[]'::jsonb,
  cautions jsonb not null default '[]'::jsonb,
  status text not null default 'pending_review'
    check (status in ('pending_review','approved','declined','released','cancelled')),
  reviewed_by uuid references staff_accounts(id),
  review_note text not null default '',
  reviewed_at timestamptz,
  released_order_id uuid references orders(id),
  created_at timestamptz not null default now()
);
create index if not exists family_guest_meals_status_idx on family_guest_meals(status);

-- RD-174: table reservations. One booked reservation per table +
-- date + meal period — the conflict rule is enforced in the API
-- (a partial unique index cannot express it across cancellations,
-- so the server checks before insert, like the rest of the app).
create table if not exists reservations (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid not null references residents(id),
  table_id uuid not null references dining_tables(id),
  service_date date not null,
  meal_period text not null check (meal_period in ('breakfast','lunch','dinner')),
  party_size int not null default 2,
  guest_count int not null default 0,
  guest_name text not null default '',
  note text not null default '',
  booked_by_staff_id uuid references staff_accounts(id),
  booked_by_family_id uuid references family_accounts(id),
  status text not null default 'booked' check (status in ('booked','cancelled')),
  created_at timestamptz not null default now()
);
create index if not exists reservations_date_idx on reservations(service_date);

-- RD-176: facility special events (manager CRUD). Event rows carry
-- NO resident data, so they may ride the public menu-board payload.
create table if not exists facility_events (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  event_date date not null,
  meal_period text check (meal_period in ('breakfast','lunch','dinner')),
  note text not null default '',
  venue text not null default '',
  created_by uuid not null references staff_accounts(id),
  created_at timestamptz not null default now()
);
create index if not exists facility_events_date_idx on facility_events(event_date);

grant all privileges on family_accounts to service_role;
grant all privileges on family_sessions to service_role;
grant all privileges on family_invites to service_role;
grant all privileges on family_consents to service_role;
grant all privileges on family_preferences to service_role;
grant all privileges on family_guest_meals to service_role;
grant all privileges on reservations to service_role;
grant all privileges on facility_events to service_role;
