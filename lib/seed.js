'use strict';
/**
 * DEMO seed data. Every resident, staff member, and menu item here is
 * fictional, created only to demonstrate ResiDine. The UI labels this
 * data "Demo" wherever it appears. No real facility data is ever seeded.
 */
const { hashPassword } = require('./auth');

function buildSeed() {
  const staff = [
    { id: 'staff-manager', full_name: 'Demo Manager', login_name: 'manager', email: 'manager@example.invalid', password_hash: hashPassword('demo-manager'), role: 'manager', active: true, failed_attempts: 0, locked_until: null },
    { id: 'staff-ava', full_name: 'Ava (Demo Server)', login_name: 'ava', email: 'ava@example.invalid', password_hash: hashPassword('demo-server'), role: 'server', active: true, failed_attempts: 0, locked_until: null },
    { id: 'staff-ben', full_name: 'Ben (Demo Server)', login_name: 'ben', email: 'ben@example.invalid', password_hash: hashPassword('demo-server'), role: 'server', active: true, failed_attempts: 0, locked_until: null },
    { id: 'staff-kitchen', full_name: 'Demo Kitchen', login_name: 'kitchen', email: 'kitchen@example.invalid', password_hash: hashPassword('demo-kitchen'), role: 'kitchen', active: true, failed_attempts: 0, locked_until: null },
    // Wave 5: the self-order kiosk / in-room device account. It can only
    // use the self-ordering endpoints; staff sign the device in.
    { id: 'staff-kiosk', full_name: 'Self-Order Kiosk (Demo)', login_name: 'kiosk', email: 'kiosk@example.invalid', password_hash: hashPassword('demo-kiosk'), role: 'kiosk', active: true, failed_attempts: 0, locked_until: null },
  ];

  const todayMD = new Date().toISOString().slice(5, 10); // MM-DD, for demo celebration flags
  const residents = [
    { id: 'res-margaret', first_name: 'Margaret', last_name: 'Ellis', apartment_number: '204', care_notes: 'Prefers a window seat.', preference_notes: 'Tea with lemon, no ice.', birth_date: `1941-${todayMD}`, anniversary_date: null, active: true },
    { id: 'res-harold', first_name: 'Harold', last_name: 'Finch', apartment_number: '207', care_notes: 'Hard of hearing; face him when speaking.', active: true },
    { id: 'res-dorothy', first_name: 'Dorothy', last_name: 'Kim', apartment_number: '210', care_notes: '', active: true },
    { id: 'res-walter', first_name: 'Walter', last_name: 'Boone', apartment_number: '215', care_notes: 'Uses a walker.', active: true },
    { id: 'res-ruth', first_name: 'Ruth', last_name: 'Alvarez', apartment_number: '218', care_notes: 'Enjoys spicy food.', preference_notes: '', birth_date: '1948-03-14', anniversary_date: `1972-${todayMD}`, active: true },
    { id: 'res-george', first_name: 'George', last_name: 'Patel', apartment_number: '221', care_notes: '', active: true },
    { id: 'res-evelyn', first_name: 'Evelyn', last_name: 'Ross', apartment_number: '224', care_notes: 'Tea before the meal.', active: true },
    { id: 'res-frank', first_name: 'Frank', last_name: 'Doyle', apartment_number: '226', care_notes: '', active: true },
    { id: 'res-beatrice', first_name: 'Beatrice', last_name: 'Lane', apartment_number: '230', care_notes: 'Reads the menu aloud to her table.', active: true },
    { id: 'res-samuel', first_name: 'Samuel', last_name: 'Ortiz', apartment_number: '233', care_notes: '', active: true },
  ];

  const dietary = [
    { id: 'diet-margaret', resident_id: 'res-margaret', diet_type: 'regular', texture: 'regular', allergies: ['peanuts'], other_restrictions: '', alcohol_allowed: true },
    { id: 'diet-harold', resident_id: 'res-harold', diet_type: 'diabetic', texture: 'regular', allergies: [], other_restrictions: '', alcohol_allowed: true },
    { id: 'diet-dorothy', resident_id: 'res-dorothy', diet_type: 'regular', texture: 'pureed', allergies: [], other_restrictions: '', alcohol_allowed: false },
    { id: 'diet-walter', resident_id: 'res-walter', diet_type: 'low-sodium', texture: 'regular', allergies: ['shellfish'], other_restrictions: '', alcohol_allowed: true },
    { id: 'diet-ruth', resident_id: 'res-ruth', diet_type: 'regular', texture: 'regular', allergies: [], other_restrictions: '', alcohol_allowed: true },
    { id: 'diet-george', resident_id: 'res-george', diet_type: 'regular', texture: 'mechanical soft', allergies: ['dairy'], other_restrictions: '', alcohol_allowed: true },
    { id: 'diet-evelyn', resident_id: 'res-evelyn', diet_type: 'heart-healthy', texture: 'regular', allergies: [], other_restrictions: '', alcohol_allowed: true },
    { id: 'diet-frank', resident_id: 'res-frank', diet_type: 'regular', texture: 'regular', allergies: [], other_restrictions: '', alcohol_allowed: false },
    { id: 'diet-beatrice', resident_id: 'res-beatrice', diet_type: 'regular', texture: 'regular', allergies: ['gluten'], other_restrictions: '', alcohol_allowed: true },
    { id: 'diet-samuel', resident_id: 'res-samuel', diet_type: 'renal', texture: 'regular', allergies: [], other_restrictions: '', alcohol_allowed: true },
  ];

  // Nutrition values below are facility-entered demonstration values for
  // the demo menu (the whole seed is fictional and labeled demo). In a
  // real deployment the facility enters its own values; ResiDine never
  // invents them. Items without values report "not entered".
  const item = (id, name, meal_period, category, extra = {}) => ({
    id, name, description: extra.description || '', meal_period, category,
    allergen_tags: extra.allergen_tags || [], nutrition_flags: extra.nutrition_flags || [],
    texture: extra.texture || 'regular', station: extra.station || (category === 'alcohol' ? 'bar' : 'kitchen'),
    price_cents: extra.price_cents || 0,
    plan_cost_units: extra.plan_cost_units != null ? extra.plan_cost_units : (category === 'entrée' || category === 'starter' ? 1 : 0),
    plan_eligible: extra.plan_eligible !== false,
    nutrition: extra.nutrition || {},
    available: true, is_86d: false,
  });

  const menu_items = [
    // Breakfast
    item('mi-eggs', 'Scrambled Eggs', 'breakfast', 'entrée', { allergen_tags: ['egg'], price_cents: 850, nutrition: { calories: 210, sodium_mg: 320, sugar_g: 1, protein_g: 12 } }),
    item('mi-oatmeal', 'Steel-Cut Oatmeal', 'breakfast', 'entrée', { texture: 'pureed', price_cents: 600 }),
    item('mi-pancakes', 'Buttermilk Pancakes', 'breakfast', 'entrée', { allergen_tags: ['gluten', 'dairy'], nutrition_flags: ['high-sugar'], price_cents: 750, nutrition: { calories: 520, sodium_mg: 640, sugar_g: 24, protein_g: 8 } }),
    item('mi-toast', 'Whole Wheat Toast', 'breakfast', 'side', { allergen_tags: ['gluten'], price_cents: 300 }),
    item('mi-coffee', 'Coffee', 'breakfast', 'beverage', { price_cents: 250 }),
    item('mi-tea', 'Herbal Tea', 'breakfast', 'beverage', { price_cents: 250 }),
    // Lunch
    item('mi-tomato-soup', 'Tomato Soup', 'lunch', 'starter', { texture: 'pureed', nutrition_flags: ['high-sodium'], price_cents: 550, nutrition: { calories: 180, sodium_mg: 890, sugar_g: 9, protein_g: 4 } }),
    item('mi-grilled-chicken', 'Grilled Chicken Sandwich', 'lunch', 'entrée', { allergen_tags: ['gluten'], price_cents: 1150, station: 'grill' }),
    item('mi-garden-salad', 'Garden Salad', 'lunch', 'entrée', { price_cents: 800, station: 'salad', nutrition: { calories: 150, sodium_mg: 210, sugar_g: 6, protein_g: 3 } }),
    item('mi-peanut-noodles', 'Peanut Noodle Bowl', 'lunch', 'entrée', { allergen_tags: ['peanuts', 'gluten'], price_cents: 1050 }),
    item('mi-mashed', 'Mashed Potatoes', 'lunch', 'side', { texture: 'pureed', allergen_tags: ['dairy'], price_cents: 400 }),
    item('mi-lemonade', 'Lemonade', 'lunch', 'beverage', { nutrition_flags: ['high-sugar'], price_cents: 350 }),
    item('mi-iced-tea', 'Unsweetened Iced Tea', 'lunch', 'beverage', { price_cents: 300 }),
    item('mi-fruit-cup', 'Fresh Fruit Cup', 'lunch', 'dessert', { price_cents: 450 }),
    // Dinner
    item('mi-salmon', 'Baked Salmon', 'dinner', 'entrée', { allergen_tags: ['fish'], price_cents: 1650, station: 'grill', nutrition: { calories: 380, sodium_mg: 420, sugar_g: 0, protein_g: 34 } }),
    item('mi-shrimp', 'Garlic Shrimp', 'dinner', 'entrée', { allergen_tags: ['shellfish'], price_cents: 1550, station: 'grill' }),
    item('mi-pot-roast', 'Pot Roast (Soft-Cut)', 'dinner', 'entrée', { texture: 'mechanical soft', nutrition_flags: ['high-sodium'], price_cents: 1450 }),
    item('mi-veg-curry', 'Vegetable Curry', 'dinner', 'entrée', { texture: 'mechanical soft', price_cents: 1200 }),
    item('mi-rice', 'Steamed Rice', 'dinner', 'side', { texture: 'mechanical soft', price_cents: 350 }),
    item('mi-house-wine', 'House Red Wine (5 oz)', 'dinner', 'alcohol', { price_cents: 900, plan_eligible: false }),
    item('mi-beer', 'Light Beer', 'dinner', 'alcohol', { allergen_tags: ['gluten'], price_cents: 600, plan_eligible: false }),
    item('mi-sparkling', 'Sparkling Water', 'dinner', 'beverage', { price_cents: 300 }),
    item('mi-choc-cake', 'Chocolate Cake', 'dinner', 'dessert', { allergen_tags: ['gluten', 'dairy'], nutrition_flags: ['high-sugar', 'high-fat'], price_cents: 550, station: 'dessert', nutrition: { calories: 450, sodium_mg: 380, sugar_g: 38, protein_g: 5 } }),
    item('mi-rice-pudding', 'Rice Pudding', 'dinner', 'dessert', { texture: 'pureed', allergen_tags: ['dairy'], price_cents: 450, station: 'dessert' }),
  ];

  const resident_favorites = [
    { id: 'fav-1', resident_id: 'res-margaret', menu_item_id: 'mi-eggs', source: 'manual', sort_order: 1 },
    { id: 'fav-2', resident_id: 'res-margaret', menu_item_id: 'mi-coffee', source: 'manual', sort_order: 2 },
    { id: 'fav-3', resident_id: 'res-harold', menu_item_id: 'mi-oatmeal', source: 'manual', sort_order: 1 },
    { id: 'fav-4', resident_id: 'res-evelyn', menu_item_id: 'mi-tea', source: 'manual', sort_order: 1 },
    { id: 'fav-5', resident_id: 'res-evelyn', menu_item_id: 'mi-salmon', source: 'manual', sort_order: 2 },
  ];

  const dining_tables = [
    { id: 'tbl-1', label: 'Table 1', seats_max: 12, venue: 'dining_room' },
    { id: 'tbl-2', label: 'Table 2', seats_max: 12, venue: 'dining_room' },
    { id: 'tbl-3', label: 'Table 3', seats_max: 12, venue: 'dining_room' },
    { id: 'tbl-4', label: 'Bistro Table 1', seats_max: 12, venue: 'bistro' },
    { id: 'tbl-5', label: 'Café Table 1', seats_max: 12, venue: 'cafe' },
    { id: 'tbl-6', label: 'Table 6', seats_max: 12, venue: 'dining_room' },
    // In-room / tray delivery destination (backlog B-06), not a seat count.
    { id: 'tbl-room', label: 'In-room tray', seats_max: 1, venue: 'in_room' },
  ];

  // Wave 2 demo meal plans and resident accounts (all fictional demo data).
  const meal_plans = [
    { id: 'plan-credits', name: 'Full Board Credits (Demo)', plan_type: 'credits', period_allowance: 90000, overage_policy: 'allow', overage_charge_cents: 0, active: true },
    { id: 'plan-meals', name: 'Two Meals Daily (Demo)', plan_type: 'meals', period_allowance: 62, overage_policy: 'block', overage_charge_cents: 0, active: true },
    { id: 'plan-points', name: 'Dining Points (Demo)', plan_type: 'points', period_allowance: 300, overage_policy: 'allow', overage_charge_cents: 0, active: true },
  ];
  const periodLabel = new Date().toISOString().slice(0, 7); // YYYY-MM
  const resident_plan_accounts = [
    { id: 'acct-margaret', resident_id: 'res-margaret', plan_id: 'plan-credits', balance: 42500, period_label: periodLabel },
    { id: 'acct-harold', resident_id: 'res-harold', plan_id: 'plan-meals', balance: 41, period_label: periodLabel },
    { id: 'acct-ruth', resident_id: 'res-ruth', plan_id: 'plan-points', balance: 120, period_label: periodLabel },
  ];

  const today = new Date().toISOString().slice(0, 10);
  const shifts = [
    { id: 'shift-1', service_date: today, meal_period: 'breakfast', staff_id: 'staff-ava', role_on_shift: 'server' },
    { id: 'shift-2', service_date: today, meal_period: 'lunch', staff_id: 'staff-ava', role_on_shift: 'server' },
    { id: 'shift-3', service_date: today, meal_period: 'dinner', staff_id: 'staff-ben', role_on_shift: 'server' },
    { id: 'shift-4', service_date: today, meal_period: 'dinner', staff_id: 'staff-kitchen', role_on_shift: 'kitchen' },
  ];

  return {
    facility_settings: [
      { id: 'facility', alcohol_enabled: true, facility_name: 'Demo Community Dining Room', demo_data: true },
    ],
    staff_accounts: staff,
    sessions: [],
    residents,
    resident_dietary: dietary,
    resident_favorites,
    menu_items,
    dining_tables,
    parties: [],
    party_seats: [],
    orders: [],
    order_items: [],
    shifts,
    audit_log: [],
    meal_plans,
    resident_plan_accounts,
    plan_transactions: [],
    preorders: [],
    preorder_items: [],
    check_payments: [],
    handover_notes: [],
    // Wave 9: menu cycles, cycle slots, and meal feedback start empty.
    menu_cycles: [],
    menu_cycle_slots: [],
    order_feedback: [],
    // Wave 9: the demo-data manifest. In this seeded store the whole
    // dataset IS the demo dataset, so the manifest lists every seed id;
    // the API derives "demo data present" from records that actually
    // exist (see lib/app.js), never from a stored flag alone. In a real
    // deployment the manager's demo-data loader writes this same shape.
    demo_loads: [{
      id: 'demo-load-seed',
      manifest: {
        staff_accounts: staff.map((r) => r.id),
        residents: residents.map((r) => r.id),
        resident_dietary: dietary.map((r) => r.id),
        resident_favorites: resident_favorites.map((r) => r.id),
        menu_items: menu_items.map((r) => r.id),
        dining_tables: dining_tables.map((r) => r.id),
        meal_plans: meal_plans.map((r) => r.id),
        resident_plan_accounts: resident_plan_accounts.map((r) => r.id),
        shifts: shifts.map((r) => r.id),
      },
      loaded_by: 'staff-manager',
    }],
  };
}

module.exports = { buildSeed };
