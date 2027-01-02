'use strict';
/* ResiDine frontend. All rules are enforced by the API; this file only
   renders and collects. An order counts as Sent only after the API
   confirms it. */
const $ = (id) => document.getElementById(id);
// [safe-storage:start]
// Wave 12 hotfix — safe device storage. Some browsers and embedded
// webviews refuse localStorage outright (blocked cookies or site
// data, strict in-app browser settings): even reading it throws.
// This script once read it in the state literal below — its first
// top-level statement — so on such a browser the whole script died
// before any event handler attached: the page rendered in full and
// every button was dead. All storage access now goes through
// storeGet / storeSet; when the real store throws, an in-memory map
// holds the preference for the session instead. Keys and values are
// unchanged ('rd-lang', 'rd-large-text'), so behavior on a healthy
// browser is identical.
const memoryStore = new Map();
function storeGet(key, fallback = null) {
  try {
    const value = localStorage.getItem(key);
    if (value !== null && value !== undefined) return value;
  } catch { /* storage refused — fall through to the session copy */ }
  return memoryStore.has(key) ? memoryStore.get(key) : fallback;
}
function storeSet(key, value) {
  memoryStore.set(key, String(value));
  try { localStorage.setItem(key, value); } catch { /* the session copy above carries it */ }
}
// [safe-storage:end]
const state = { me: null, settings: null, seats: [], party: null, cart: [], menu: [], menuAll: null, myOrders: [], floorView: 'floor', floorStates: [], lastBlocked: null, lang: storeGet('rd-lang') || 'en', selfResident: null, selfCart: [], poResident: null, poCart: [], poMenu: [], kdsTickets: [], largeText: storeGet('rd-large-text') === '1', cycleSel: null, challengeToken: null, account: null, enrolling: false, resetTimer: null, codeTimer: null, activeView: null, allergens: null, ownerGuardDismissed: false, iddsiData: null, iddsiMappings: { food: {}, liquid: {} },
  // Phase 3: live digest (RD-162), kitchen sound (RD-161), and the
  // offline draft / pending-send store (RD-166).
  liveDigest: null, kdsSound: storeGet('rd-kds-sound') === '1', kdsSnapshot: {}, sendKey: null, sendKeySig: null, draftChecked: false, online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  // Phase 4: family session (RD-170..RD-173) and the kiosk
  // read-aloud preference (RD-169) — on unless this device turned
  // it off; it is a device preference, like large text.
  fam: null, speak: storeGet('rd-kiosk-speak') !== '0', selfReviewed: true };
const money = (cents) => `$${((cents || 0) / 100).toFixed(2)}`;

// B-08: Spanish toggle for staff screens. Static screen chrome is
// translated; resident names, menu data, and order content come from the
// database and stay as entered (the same honest pattern used in the
// project's banking application).
const I18N = {
  en: { signin: 'Staff sign in', signin_btn: 'Sign in', family_menu: "Family menu — view this week's dishes", family_title: 'Menu for families', family_note: 'Nutrition values are entered by the facility. Items marked "not entered" have no values on file.', tab_orders: 'My orders', tab_table: 'New table', tab_residents: 'Residents', tab_preorders: 'Pre-orders', tab_handover: 'Handover', tab_menu: 'Menu', tab_staff: 'Staff & roster', tab_plans: 'Meal plans', tab_reports: 'Reports', tab_settings: 'Settings', kitchen_now: 'Kitchen right now', my_orders: 'My orders today', preorders_title: 'Pre-orders — plan a later meal', preorders_note: 'Choose a resident, a date, and a meal. A manager reviews every pre-order before it can reach the kitchen.', po_save: 'Save pre-order', po_submit: 'Save & send for manager review', po_mine: 'My pre-orders', handover_title: 'Shift handover notes', handover_new: 'New note for the next shift', handover_add: 'Add note', course: 'Course for next items', order_type: 'Order type', voice: 'Voice note / repeat', review: 'Review', send: 'Send whole order to kitchen', kds_load: 'Kitchen load', kds_tickets: 'Tickets (oldest first)', station: 'Station', venue: 'Venue', self_title: 'Order your meal', self_note: 'Find your name, pick your dishes, and send. If a dish is not right for your dietary record, a staff member will help you choose another.', self_where: 'Where will you eat?', meal: 'Meal', self_send: 'Send my order',
    view_server: 'Server view', view_kitchen: 'Kitchen view', view_manager: 'Manager view', back: 'Back', my_account: 'My account', resident_lookup: 'Resident lookup', board86: '86 board — tap to mark sold out / back', search_resident: 'Search resident', service_date: 'Service date', your_name_apt: 'Your name or apartment number',
    close: 'Close', cancel: 'Cancel', save: 'Save', saved: 'Saved.', remove: 'Remove', add: 'Add', dlg_ok: 'OK', loading: 'Loading…', pw_show: 'Show', pw_hide: 'Hide',
    order_sent: 'Order sent to the kitchen.', override_sent: 'Order sent with manager override (recorded in the audit log).', popup_blocked: 'Pop-ups are blocked; allow them to print.', guest_seat: 'Guest seat', guest_name_label: 'Guest name (for example, "Guest — Mrs. Ellis’s daughter")', special_instructions: 'Special instructions', special_instructions_ph: 'For example, "sauce on the side"',
    tables_title: 'Tables', add_table: 'Add table', edit_table: 'Edit table', delete_table: 'Delete table', table_label: 'Table label', seats_label: 'Seats', venue_label: 'Venue', shape_label: 'Shape', pos_x: 'Position X', pos_y: 'Position Y', confirm_delete_table: 'Delete this table? Tables with open parties or orders still in service cannot be deleted.', table_saved: 'Table saved.', table_deleted: 'Table deleted.',
    owner_guard_title: 'Protect the owner account', owner_guard_body: 'This owner account could be locked out permanently: it has no recovery path yet. Add an email address and turn on two-factor sign-in, and save the recovery codes somewhere safe.', owner_missing_email: 'No email on file — password reset by email is impossible.', owner_missing_2fa: 'Two-factor sign-in is off.', owner_add_email: 'Add my email', owner_setup_2fa: 'Set up two-factor sign-in', owner_dismiss: 'Later',
    smtp_title: 'Email delivery (SMTP)', smtp_steps_intro: 'Password-reset and security codes are emailed only when the site has mail credentials. To turn email on, the site owner adds two environment variables in Netlify — never in this app:', smtp_step1: 'In Netlify, open this site → Site settings → Environment variables.', smtp_step2: 'Add SMTP_USER with the sending mailbox address.', smtp_step3: 'Add SMTP_PASS with that mailbox’s app password.', smtp_step4: 'Redeploy the site. This screen then shows email as configured.',
    allergen_review_title: 'Allergen tags needing review', allergen_review_none: 'Every allergen tag in use matches the shared allergen list.', allergen_review_body: 'These tags do not exactly match the shared allergen list, so they were never auto-mapped. Open the resident or dish and resolve each one by hand — keep it as a custom entry, map it, or remove it. Until then, each tag still blocks dishes carrying the same tag.',
    dietary_title: 'Dietary record', allergies_label: 'Allergies (shared list)', severity_label: 'Severity', mild: 'Mild', moderate: 'Moderate', severe: 'Severe', custom_allergen: 'Custom allergen', custom_ph: 'e.g., cashews, mustard', diet_type_label: 'Diet type', texture_label: 'Food texture', liquid_label: 'Liquid thickness (IDDSI-aligned)', fluid_label: 'Fluid limit', fluid_ph: 'e.g., 1500 ml per day', dislikes_label: 'Dislikes', notes_label: 'Notes / other restrictions', alcohol_label: 'Alcohol allowed', last_updated: 'Last updated', by_label: 'by', needs_review: 'Needs review — not on the shared list', legacy_keep: 'Keep as-is for now', legacy_custom: 'Keep as a custom entry', legacy_remove: 'Remove it', legacy_map: 'Map to',
    photo_for: 'Photo for', upload_photo: 'Upload photo', choose_image_first: 'Choose an image file first.', consent_required: 'Consent must be confirmed before a photo can be stored.', consent_text: 'The resident or their representative has consented to this photo being stored for identity confirmation at the table.', confirm_remove_photo: 'Remove this resident’s photo?',
    price_dollars: 'Price (dollars)', missed_notyet: 'The cutoff for this meal has not passed yet in facility time, so nobody is flagged yet.', missed_heading: 'Missed-meal check', facility_time_title: 'Facility time', timezone_label: 'Time zone', meal_hours_title: 'Meal hours', meal_start: 'starts', meal_cutoff: 'cutoff',
    confirm_plan_reset: 'Reset the period for ALL plan accounts? Balances return to the plan allowance.', confirm_demo_remove: 'Remove all demo data? Only the flagged demo records are deleted — your own residents, menus, and staff stay exactly as they are.', confirm_cycle_delete: 'Delete this menu cycle and all its day assignments? Menu items themselves are not deleted.', review_note_label: 'Note for the server (optional)',
    safety_safe: 'Safe', safety_caution: 'Caution', safety_blocked: 'Blocked', not_reviewed: 'Not reviewed', reviewed_by: 'Reviewed by', saving_reviews: 'Saving this form marks the record reviewed by you.', iddsi_food_label: 'IDDSI food level', iddsi_drink_label: 'IDDSI drink level', iddsi_dish_label: 'IDDSI level', iddsi_not_set: 'Not set', cautions_recorded: 'Caution recorded on the order:', override_reason_label: 'Reason (required — kept in the permanent override log)', override_reason_required: 'Type the reason for this override — it is kept in the permanent override log.', override_log_title: 'Permanent override log', override_log_note: 'Every manager override of a safety block, with its reason. This log cannot be edited or deleted in the app.', no_overrides: 'No overrides recorded.', col_when: 'When', col_who: 'Manager', col_resident: 'Resident', col_dish: 'Dish', col_reason: 'Reason', col_asked: 'Asked by', diet_alert_banner: 'Diet changed — now blocked, do not serve', resolve_flag: 'Resolve flag', resolve_reason_ph: 'Why may the kitchen proceed?', allergy_confirm: 'Confirm allergy items', allergy_confirmed_by: 'Allergy items confirmed by', mobility_label: 'Mobility needs', mobility_ph: 'e.g., wheelchair; needs a chair with arms', usual_table_label: 'Usual table', usual_seat_label: 'Usual seat', profile: 'Profile', order_history: 'Order history', no_orders_yet: 'No orders yet.', diet_summary: 'Diet summary', favorites_label: 'Favorites', iddsi_mapping_title: 'IDDSI mapping', iddsi_mapping_body: 'Legacy texture and liquid-thickness values are never mapped automatically. Assign each value in use its IDDSI level; until a value is mapped, orders involving it show a caution instead of a confirmed safe.', needs_mapping: 'Needs mapping', mapping_saved: 'Mapping saved.', col_value: 'Value in use', col_level: 'IDDSI level', unmapped: 'Not mapped', cautions_heading: 'Cautions — allowed, recorded on the order', blocked_heading: 'Blocked — manager override required',
    plan_view: 'Plan', floor_drag_hint: 'Drag tables to arrange the room — positions save when you drop. Arrow keys move a focused table.', unplaced: 'Not placed yet:', needs_attention: 'Needs attention', add_photo: 'Add photo', dish_photo_for: 'Dish photo', items_added: 'Added to the order', items_not_added: 'Not added', reason_sold_out: 'Sold out (86’d)', reason_not_today: 'Not on today’s menu for this meal', usual_title: 'The usual', repeat_title: 'Same as last time', substitute: 'Substitute', sub_title: 'Substitute dish', subbed: 'Subbed', choose_sub: 'Choose the replacement dish', sub_done: 'Substitution saved.', undo: 'Undo last change', undo_done: 'Last kitchen change undone.', all_day: 'All-day count', all_day_items: 'items on today’s orders', kds_sound: 'Sounds', kitchen_times_title: 'Kitchen warning times', warn_at_label: 'Ticket turns amber at (minutes)', late_at_label: 'Ticket turns red at (minutes)', not_sent: 'Not sent', not_sent_body: 'No connection — this order is saved on this device only. It has NOT reached the kitchen.', pending_sends: 'Pending sends', retry_send: 'Retry send', discard: 'Discard', offline: 'Offline', online: 'Online', draft_found: 'Unsent draft found', draft_body: 'An order draft from earlier is saved on this device. Resume it to keep working on it, or discard it.', resume: 'Resume draft', pending_none: 'No pending sends.', send_saved_pending: 'Saved on this device — not sent yet.',
    kiosk_speak: 'Read aloud', kiosk_speak_on: 'Read aloud on', kiosk_speak_off: 'Read aloud off', kiosk_for: 'Ordering for', kiosk_added: 'added to your order', kiosk_blocked: "This dish isn't safe for you — a staff member can help you pick another.", kiosk_not_reviewed: "We haven't finished checking your dietary record yet — a staff member can help you choose.", kiosk_caution: 'Your order is sent. A staff member will double-check one dish with you.', kiosk_sent: 'Thank you — your order is with the kitchen.', kiosk_sent_room: 'Thank you — your order is with the kitchen and will be brought to your room.', self_this_is_me: 'This is me', self_add_first: 'Add at least one dish first.', self_nothing: 'Nothing added yet. Tap dishes to add them.',
    fam_signin_title: 'Family sign in', fam_signin_note: 'For family members with an invitation from the dining team.', fam_email: 'Email', fam_password: 'Password', fam_signin_btn: 'Sign in', fam_invite_title: 'Have an invite?', fam_invite_note: 'Enter the invite code the dining team gave you, then choose your password.', fam_invite_code: 'Invite code', fam_new_password: 'Choose a password', fam_accept_btn: 'Create my account', fam_created: 'Your account is created. Sign in above — the dining team will confirm consent, and then this screen opens fully.', fam_waiting_title: 'One more step', fam_waiting_body: 'Your account is ready. Before you can see menus or book meals, the facility records consent for your resident. Please ask the dining team — this screen opens as soon as it is recorded.', fam_for: 'Family access for', fam_menu: 'Menu', fam_book_title: 'Book a guest meal', fam_book_note: "Book dishes for your resident and for guests joining them. The resident's dishes are checked against their dietary record, just like any order.", fam_date: 'Date', fam_resident_dishes: 'Dishes for your resident', fam_guest_dishes: 'Dishes for guests', fam_guest_name: 'Guest name(s)', fam_guest_count: 'How many guests', fam_book_btn: 'Send booking for staff review', fam_booked: 'Booking sent. The dining team will review it — watch the status below.', fam_my_bookings: 'My guest-meal bookings', fam_none_bookings: 'No bookings yet.', fam_pref_title: 'Send a preference', fam_pref_note: 'Tell the team what your resident likes or dislikes. Staff review every preference before it is added to the resident’s notes. Preferences never change the dietary record — only the care team can do that.', fam_pref_kind: 'Kind', fam_like: 'Likes', fam_dislike: 'Dislikes', fam_note_kind: 'Note', fam_pref_dish: 'Dish (optional)', fam_pref_text: 'Preference', fam_pref_send: 'Send for staff review', fam_pref_sent: 'Sent. Staff will review it.', fam_my_prefs: 'My preferences', fam_none_prefs: 'No preferences sent yet.', fam_status_pending_review: 'Waiting for staff review', fam_status_pending: 'Waiting for review', fam_status_approved: 'Approved', fam_status_declined: 'Declined', fam_status_released: 'Sent to the kitchen', fam_status_cancelled: 'Cancelled', fam_status_booked: 'Booked', fam_res_title: 'Table reservations', fam_res_book: 'Book a table', fam_table: 'Table', fam_party_size: 'People in total', fam_res_btn: 'Book the table', fam_res_booked: 'Table booked.', fam_my_res: 'Upcoming reservations', fam_none_res: 'No upcoming reservations.', fam_events_title: 'Coming up at the facility', fam_none_events: 'No events coming up.', fam_all_day: 'All day', fam_birthday: 'Birthday', fam_today: 'today', fam_in_days: 'in {n} days', fam_res_conflict: 'That table is already reserved for that meal. Choose another table or another meal.', res_today: "Today's reservations", res_none: 'No reservations today.', ev_today: "Today's events", ev_none: 'No events today.', guests_word: 'guests',
    mf_title: 'Family & events', mf_invites: 'Family invitations', mf_invite_note: 'An invitation creates one family account for one resident. Share the invite link or code with the family member yourself — email is not configured, so nothing is sent automatically.', mf_family_name: 'Family member name', mf_create_invite: 'Create invitation', mf_invite_created: 'Invitation created — share this link or code once; it cannot be shown again.', mf_accounts: 'Family accounts & consent', mf_consent_note: 'Consent is recorded by the manager on the resident’s behalf, per facility practice. Note below how consent was given (for example, a signed form on file). Nothing is visible to the family account until consent is recorded; revoking it stops access immediately.', mf_grant: 'Record consent', mf_revoke: 'Revoke', mf_deactivate: 'Deactivate account', mf_scope: 'Scope', mf_notes: 'Notes (how consent was given)', mf_no_consent: 'No consent recorded', mf_pref_queue: 'Preference review queue', mf_gm_queue: 'Guest-meal bookings', mf_approve: 'Approve', mf_decline: 'Decline', mf_release: 'Release to kitchen', mf_review_note: 'Note (optional)', mf_reservations: 'Reservations', mf_events: 'Special events', mf_event_title: 'Event title', mf_add_event: 'Add event', mf_birthdays: 'Upcoming birthdays (30 days)', mf_turning: 'turns', mf_invited_for: 'Invited for', mf_revoke_invite: 'Revoke invite' },
  es: { signin: 'Inicio de sesión del personal', signin_btn: 'Iniciar sesión', family_menu: 'Menú familiar — vea los platos de esta semana', family_title: 'Menú para familias', family_note: 'Los valores nutricionales los ingresa el centro. Los artículos marcados como "no ingresado" no tienen valores registrados.', tab_orders: 'Mis pedidos', tab_table: 'Mesa nueva', tab_residents: 'Residentes', tab_preorders: 'Pedidos anticipados', tab_handover: 'Entrega de turno', tab_menu: 'Menú', tab_staff: 'Personal y turnos', tab_plans: 'Planes de comida', tab_reports: 'Informes', tab_settings: 'Ajustes', kitchen_now: 'Cocina ahora', my_orders: 'Mis pedidos de hoy', preorders_title: 'Pedidos anticipados — planifique una comida', preorders_note: 'Elija un residente, una fecha y una comida. Un gerente revisa cada pedido anticipado antes de que llegue a la cocina.', po_save: 'Guardar pedido anticipado', po_submit: 'Guardar y enviar a revisión del gerente', po_mine: 'Mis pedidos anticipados', handover_title: 'Notas de entrega de turno', handover_new: 'Nueva nota para el siguiente turno', handover_add: 'Agregar nota', course: 'Tiempo para los próximos platos', order_type: 'Tipo de pedido', voice: 'Nota de voz / repetir', review: 'Revisar', send: 'Enviar todo el pedido a la cocina', kds_load: 'Carga de cocina', kds_tickets: 'Tickets (más antiguos primero)', station: 'Estación', venue: 'Lugar', self_title: 'Pida su comida', self_note: 'Encuentre su nombre, elija sus platos y envíe. Si un plato no es adecuado para su registro dietético, un miembro del personal le ayudará a elegir otro.', self_where: '¿Dónde comerá?', meal: 'Comida', self_send: 'Enviar mi pedido',
    view_server: 'Vista del mesero', view_kitchen: 'Vista de cocina', view_manager: 'Vista del gerente', back: 'Atrás', my_account: 'Mi cuenta', resident_lookup: 'Buscar residentes', board86: 'Tablero 86 — toque para marcar agotado / disponible', search_resident: 'Buscar residente', service_date: 'Fecha de servicio', your_name_apt: 'Su nombre o número de apartamento',
    close: 'Cerrar', cancel: 'Cancelar', save: 'Guardar', saved: 'Guardado.', remove: 'Quitar', add: 'Agregar', dlg_ok: 'Aceptar', loading: 'Cargando…', pw_show: 'Mostrar', pw_hide: 'Ocultar',
    order_sent: 'Pedido enviado a la cocina.', override_sent: 'Pedido enviado con autorización del gerente (registrado en el registro de auditoría).', popup_blocked: 'Las ventanas emergentes están bloqueadas; permítalas para imprimir.', guest_seat: 'Asiento de invitado', guest_name_label: 'Nombre del invitado (por ejemplo, "Invitada — la hija de la Sra. Ellis")', special_instructions: 'Instrucciones especiales', special_instructions_ph: 'Por ejemplo, "la salsa aparte"',
    tables_title: 'Mesas', add_table: 'Agregar mesa', edit_table: 'Editar mesa', delete_table: 'Eliminar mesa', table_label: 'Etiqueta de la mesa', seats_label: 'Asientos', venue_label: 'Lugar', shape_label: 'Forma', pos_x: 'Posición X', pos_y: 'Posición Y', confirm_delete_table: '¿Eliminar esta mesa? Las mesas con grupos abiertos o pedidos en servicio no se pueden eliminar.', table_saved: 'Mesa guardada.', table_deleted: 'Mesa eliminada.',
    owner_guard_title: 'Proteja la cuenta del propietario', owner_guard_body: 'Esta cuenta de propietario podría quedar bloqueada para siempre: aún no tiene una vía de recuperación. Agregue un correo electrónico y active la verificación en dos pasos, y guarde los códigos de recuperación en un lugar seguro.', owner_missing_email: 'No hay correo registrado — el restablecimiento por correo es imposible.', owner_missing_2fa: 'La verificación en dos pasos está desactivada.', owner_add_email: 'Agregar mi correo', owner_setup_2fa: 'Activar la verificación en dos pasos', owner_dismiss: 'Más tarde',
    smtp_title: 'Envío de correo (SMTP)', smtp_steps_intro: 'Los códigos de restablecimiento y de seguridad solo se envían cuando el sitio tiene credenciales de correo. Para activar el correo, el propietario del sitio agrega dos variables de entorno en Netlify — nunca en esta aplicación:', smtp_step1: 'En Netlify, abra este sitio → Configuración del sitio → Variables de entorno.', smtp_step2: 'Agregue SMTP_USER con la dirección del buzón de envío.', smtp_step3: 'Agregue SMTP_PASS con la contraseña de aplicación de ese buzón.', smtp_step4: 'Vuelva a desplegar el sitio. Esta pantalla mostrará entonces el correo como configurado.',
    allergen_review_title: 'Etiquetas de alérgenos por revisar', allergen_review_none: 'Todas las etiquetas de alérgenos en uso coinciden con la lista compartida de alérgenos.', allergen_review_body: 'Estas etiquetas no coinciden exactamente con la lista compartida de alérgenos, por lo que nunca se asignaron automáticamente. Abra el residente o el plato y resuelva cada una a mano: consérvela como entrada personalizada, asígnela o elimínela. Mientras tanto, cada etiqueta sigue bloqueando los platos que llevan la misma etiqueta.',
    dietary_title: 'Registro dietético', allergies_label: 'Alergias (lista compartida)', severity_label: 'Gravedad', mild: 'Leve', moderate: 'Moderada', severe: 'Grave', custom_allergen: 'Alérgeno personalizado', custom_ph: 'p. ej., anacardos, mostaza', diet_type_label: 'Tipo de dieta', texture_label: 'Textura de los alimentos', liquid_label: 'Espesor de líquidos (alineado con IDDSI)', fluid_label: 'Límite de líquidos', fluid_ph: 'p. ej., 1500 ml al día', dislikes_label: 'No le gusta', notes_label: 'Notas / otras restricciones', alcohol_label: 'Alcohol permitido', last_updated: 'Última actualización', by_label: 'por', needs_review: 'Por revisar — no está en la lista compartida', legacy_keep: 'Conservar tal cual por ahora', legacy_custom: 'Conservar como entrada personalizada', legacy_remove: 'Eliminarla', legacy_map: 'Asignar a',
    photo_for: 'Foto de', upload_photo: 'Subir foto', choose_image_first: 'Primero elija un archivo de imagen.', consent_required: 'Debe confirmarse el consentimiento antes de guardar una foto.', consent_text: 'El residente o su representante ha consentido que esta foto se guarde para confirmar su identidad en la mesa.', confirm_remove_photo: '¿Eliminar la foto de este residente?',
    price_dollars: 'Precio (dólares)', missed_notyet: 'La hora límite de esta comida aún no ha pasado en la hora del centro, así que todavía no se marca a nadie.', missed_heading: 'Control de comidas perdidas', facility_time_title: 'Hora del centro', timezone_label: 'Zona horaria', meal_hours_title: 'Horario de comidas', meal_start: 'empieza', meal_cutoff: 'límite',
    confirm_plan_reset: '¿Restablecer el período para TODAS las cuentas de planes? Los saldos vuelven a la asignación del plan.', confirm_demo_remove: '¿Eliminar todos los datos de demostración? Solo se eliminan los registros marcados como demostración — sus propios residentes, menús y personal quedan exactamente como están.', confirm_cycle_delete: '¿Eliminar este ciclo de menú y todas sus asignaciones de días? Los platos en sí no se eliminan.', review_note_label: 'Nota para el mesero (opcional)',
    safety_safe: 'Seguro', safety_caution: 'Precaución', safety_blocked: 'Bloqueado', not_reviewed: 'Sin revisar', reviewed_by: 'Revisado por', saving_reviews: 'Guardar este formulario marca el registro como revisado por usted.', iddsi_food_label: 'Nivel IDDSI de alimentos', iddsi_drink_label: 'Nivel IDDSI de bebidas', iddsi_dish_label: 'Nivel IDDSI', iddsi_not_set: 'Sin asignar', cautions_recorded: 'Precaución registrada en el pedido:', override_reason_label: 'Motivo (obligatorio — se guarda en el registro permanente de autorizaciones)', override_reason_required: 'Escriba el motivo de esta autorización — se guarda en el registro permanente.', override_log_title: 'Registro permanente de autorizaciones', override_log_note: 'Cada autorización de un gerente sobre un bloqueo de seguridad, con su motivo. Este registro no se puede editar ni eliminar en la aplicación.', no_overrides: 'No hay autorizaciones registradas.', col_when: 'Cuándo', col_who: 'Gerente', col_resident: 'Residente', col_dish: 'Plato', col_reason: 'Motivo', col_asked: 'Solicitado por', diet_alert_banner: 'La dieta cambió — ahora está bloqueado, no servir', resolve_flag: 'Resolver marca', resolve_reason_ph: '¿Por qué puede continuar la cocina?', allergy_confirm: 'Confirmar platos con alérgenos', allergy_confirmed_by: 'Platos con alérgenos confirmados por', mobility_label: 'Necesidades de movilidad', mobility_ph: 'p. ej., silla de ruedas; necesita una silla con brazos', usual_table_label: 'Mesa habitual', usual_seat_label: 'Asiento habitual', profile: 'Perfil', order_history: 'Historial de pedidos', no_orders_yet: 'Aún no hay pedidos.', diet_summary: 'Resumen de la dieta', favorites_label: 'Favoritos', iddsi_mapping_title: 'Asignación IDDSI', iddsi_mapping_body: 'Los valores antiguos de textura y espesor de líquidos nunca se asignan automáticamente. Asigne a cada valor en uso su nivel IDDSI; hasta que un valor esté asignado, los pedidos que lo incluyan muestran una precaución en lugar de un seguro confirmado.', needs_mapping: 'Necesita asignación', mapping_saved: 'Asignación guardada.', col_value: 'Valor en uso', col_level: 'Nivel IDDSI', unmapped: 'Sin asignar', cautions_heading: 'Precauciones — permitido, registrado en el pedido', blocked_heading: 'Bloqueado — se requiere autorización del gerente',
    plan_view: 'Plano', floor_drag_hint: 'Arrastre las mesas para organizar el salón — las posiciones se guardan al soltar. Las flechas del teclado mueven una mesa enfocada.', unplaced: 'Aún sin colocar:', needs_attention: 'Necesita atención', add_photo: 'Agregar foto', dish_photo_for: 'Foto del plato', items_added: 'Agregado al pedido', items_not_added: 'No agregado', reason_sold_out: 'Agotado (86)', reason_not_today: 'No está en el menú de hoy para esta comida', usual_title: 'Lo habitual', repeat_title: 'Igual que la última vez', substitute: 'Sustituir', sub_title: 'Sustituir plato', subbed: 'Sustituido', choose_sub: 'Elija el plato de reemplazo', sub_done: 'Sustitución guardada.', undo: 'Deshacer último cambio', undo_done: 'Último cambio de cocina deshecho.', all_day: 'Conteo del día', all_day_items: 'platos en los pedidos de hoy', kds_sound: 'Sonidos', kitchen_times_title: 'Tiempos de aviso de cocina', warn_at_label: 'El ticket se pone ámbar a los (minutos)', late_at_label: 'El ticket se pone rojo a los (minutos)', not_sent: 'No enviado', not_sent_body: 'Sin conexión — este pedido está guardado solo en este dispositivo. NO ha llegado a la cocina.', pending_sends: 'Envíos pendientes', retry_send: 'Reintentar envío', discard: 'Descartar', offline: 'Sin conexión', online: 'En línea', draft_found: 'Borrador sin enviar encontrado', draft_body: 'Hay un borrador de pedido de antes guardado en este dispositivo. Reanúdelo para seguir trabajando en él, o descártelo.', resume: 'Reanudar borrador', pending_none: 'No hay envíos pendientes.', send_saved_pending: 'Guardado en este dispositivo — aún no enviado.',
    kiosk_speak: 'Lectura en voz alta', kiosk_speak_on: 'Lectura en voz alta activada', kiosk_speak_off: 'Lectura en voz alta desactivada', kiosk_for: 'Pedido para', kiosk_added: 'agregado a su pedido', kiosk_blocked: 'Este plato no es seguro para usted — un miembro del personal puede ayudarle a elegir otro.', kiosk_not_reviewed: 'Aún no hemos terminado de revisar su registro dietético — un miembro del personal puede ayudarle a elegir.', kiosk_caution: 'Su pedido fue enviado. Un miembro del personal revisará un plato con usted.', kiosk_sent: 'Gracias — su pedido está en la cocina.', kiosk_sent_room: 'Gracias — su pedido está en la cocina y se lo llevarán a su habitación.', self_this_is_me: 'Soy yo', self_add_first: 'Primero agregue al menos un plato.', self_nothing: 'Aún no hay nada. Toque los platos para agregarlos.',
    fam_signin_title: 'Acceso para familiares', fam_signin_note: 'Para familiares con una invitación del equipo del comedor.', fam_email: 'Correo electrónico', fam_password: 'Contraseña', fam_signin_btn: 'Iniciar sesión', fam_invite_title: '¿Tiene una invitación?', fam_invite_note: 'Ingrese el código de invitación que le dio el equipo del comedor y luego elija su contraseña.', fam_invite_code: 'Código de invitación', fam_new_password: 'Elija una contraseña', fam_accept_btn: 'Crear mi cuenta', fam_created: 'Su cuenta fue creada. Inicie sesión arriba — el equipo del comedor confirmará el consentimiento y luego esta pantalla se abrirá por completo.', fam_waiting_title: 'Un paso más', fam_waiting_body: 'Su cuenta está lista. Antes de que pueda ver menús o reservar comidas, el centro registra el consentimiento de su residente. Pregunte al equipo del comedor — esta pantalla se abrirá en cuanto se registre.', fam_for: 'Acceso familiar para', fam_menu: 'Menú', fam_book_title: 'Reservar una comida con invitados', fam_book_note: 'Reserve platos para su residente y para los invitados que lo acompañen. Los platos del residente se revisan contra su registro dietético, como cualquier pedido.', fam_date: 'Fecha', fam_resident_dishes: 'Platos para su residente', fam_guest_dishes: 'Platos para los invitados', fam_guest_name: 'Nombre de los invitados', fam_guest_count: 'Cuántos invitados', fam_book_btn: 'Enviar la reserva a revisión del personal', fam_booked: 'Reserva enviada. El equipo del comedor la revisará — vea el estado abajo.', fam_my_bookings: 'Mis reservas de comidas con invitados', fam_none_bookings: 'Aún no hay reservas.', fam_pref_title: 'Enviar una preferencia', fam_pref_note: 'Cuente al equipo qué le gusta o no le gusta a su residente. El personal revisa cada preferencia antes de agregarla a las notas del residente. Las preferencias nunca cambian el registro dietético — solo el equipo de cuidados puede hacerlo.', fam_pref_kind: 'Tipo', fam_like: 'Le gusta', fam_dislike: 'No le gusta', fam_note_kind: 'Nota', fam_pref_dish: 'Plato (opcional)', fam_pref_text: 'Preferencia', fam_pref_send: 'Enviar a revisión del personal', fam_pref_sent: 'Enviado. El personal lo revisará.', fam_my_prefs: 'Mis preferencias', fam_none_prefs: 'Aún no ha enviado preferencias.', fam_status_pending_review: 'En espera de revisión del personal', fam_status_pending: 'En espera de revisión', fam_status_approved: 'Aprobada', fam_status_declined: 'Rechazada', fam_status_released: 'Enviado a la cocina', fam_status_cancelled: 'Cancelada', fam_status_booked: 'Reservada', fam_res_title: 'Reservas de mesa', fam_res_book: 'Reservar una mesa', fam_table: 'Mesa', fam_party_size: 'Personas en total', fam_res_btn: 'Reservar la mesa', fam_res_booked: 'Mesa reservada.', fam_my_res: 'Próximas reservas', fam_none_res: 'No hay próximas reservas.', fam_events_title: 'Próximamente en el centro', fam_none_events: 'No hay eventos próximos.', fam_all_day: 'Todo el día', fam_birthday: 'Cumpleaños', fam_today: 'hoy', fam_in_days: 'en {n} días', fam_res_conflict: 'Esa mesa ya está reservada para esa comida. Elija otra mesa u otra comida.', res_today: 'Reservas de hoy', res_none: 'No hay reservas hoy.', ev_today: 'Eventos de hoy', ev_none: 'No hay eventos hoy.', guests_word: 'invitados',
    mf_title: 'Familia y eventos', mf_invites: 'Invitaciones para familiares', mf_invite_note: 'Una invitación crea una cuenta familiar para un residente. Comparta el enlace o código de invitación con el familiar usted mismo — el correo no está configurado, así que no se envía nada automáticamente.', mf_family_name: 'Nombre del familiar', mf_create_invite: 'Crear invitación', mf_invite_created: 'Invitación creada — comparta este enlace o código una vez; no se puede volver a mostrar.', mf_accounts: 'Cuentas familiares y consentimiento', mf_consent_note: 'El consentimiento lo registra el gerente en nombre del residente, según la práctica del centro. Anote abajo cómo se dio el consentimiento (por ejemplo, un formulario firmado en archivo). La cuenta familiar no ve nada hasta que se registra el consentimiento; revocarlo detiene el acceso de inmediato.', mf_grant: 'Registrar consentimiento', mf_revoke: 'Revocar', mf_deactivate: 'Desactivar cuenta', mf_scope: 'Alcance', mf_notes: 'Notas (cómo se dio el consentimiento)', mf_no_consent: 'Sin consentimiento registrado', mf_pref_queue: 'Cola de revisión de preferencias', mf_gm_queue: 'Reservas de comidas con invitados', mf_approve: 'Aprobar', mf_decline: 'Rechazar', mf_release: 'Enviar a la cocina', mf_review_note: 'Nota (opcional)', mf_reservations: 'Reservas', mf_events: 'Eventos especiales', mf_event_title: 'Título del evento', mf_add_event: 'Agregar evento', mf_birthdays: 'Cumpleaños próximos (30 días)', mf_turning: 'cumple', mf_invited_for: 'Invitado para', mf_revoke_invite: 'Revocar invitación' },
};
// Phase 1 (RD-138): server error strings the client shows raw are
// mapped here, so a Spanish session never surfaces an English error.
const ERR_ES = {
  'Sign in required.': 'Es necesario iniciar sesión.',
  'Demo visitor accounts are read-only. Sign in with a staff account to make changes.': 'Las cuentas de visitante de demostración son de solo lectura. Inicie sesión con una cuenta del personal para hacer cambios.',
  'Hard stop: this order conflicts with a resident dietary record or meal plan. A manager override is required.': 'Bloqueo de seguridad: este pedido entra en conflicto con el registro dietético o el plan de comidas de un residente. Se requiere la autorización de un gerente.',
  'Add at least one item before sending.': 'Agregue al menos un plato antes de enviar.',
  'This party has already been sent.': 'Este grupo ya fue enviado.',
  'Resident not found.': 'Residente no encontrado.',
  'Menu item not found.': 'Plato no encontrado.',
  'Table not found.': 'Mesa no encontrada.',
  'Your current password is not correct.': 'Su contraseña actual no es correcta.',
  'That code is not correct. Check the code in your authenticator app and try again.': 'Ese código no es correcto. Revise el código en su aplicación de autenticación e inténtelo de nuevo.',
  'label is required.': 'La etiqueta es obligatoria.',
  'first_name, last_name and apartment_number are required.': 'Se requieren nombre, apellido y número de apartamento.',
  'name, meal_period and category are required.': 'Se requieren nombre, comida y categoría.',
  'A manager override needs a reason. The manager must type why this blocked item is being served anyway — the reason is kept in the permanent override log.': 'Una autorización del gerente necesita un motivo. El gerente debe escribir por qué este plato bloqueado se servirá de todos modos — el motivo se guarda en el registro permanente de autorizaciones.',
  'This ticket has allergy items. Confirm the allergy items before marking it ready.': 'Este ticket tiene platos con alérgenos. Confirme los platos con alérgenos antes de marcarlo listo.',
  'This ticket has an item flagged "diet changed — now blocked, do not serve". A manager must resolve the flag before the ticket can be marked ready.': 'Este ticket tiene un plato marcado "la dieta cambió — ahora está bloqueado, no servir". Un gerente debe resolver la marca antes de que el ticket pueda marcarse listo.',
  'Resolving a diet-change flag needs a reason — it is kept with the ticket record.': 'Resolver una marca de cambio de dieta necesita un motivo — se guarda con el registro del ticket.',
  'Some items cannot be ordered for this resident because of their dietary record or meal plan. Please ask a staff member for help.': 'Algunos platos no se pueden pedir para este residente por su registro dietético o plan de comidas. Pida ayuda a un miembro del personal.',
  'Dietary hard stop: this pre-order conflicts with the resident dietary record. A manager override is required.': 'Bloqueo dietético: este pedido anticipado entra en conflicto con el registro dietético del residente. Se requiere la autorización de un gerente.',
  'Hard stop: the substitute conflicts with a resident dietary record or meal plan. A manager override is required.': 'Bloqueo de seguridad: el sustituto entra en conflicto con el registro dietético o el plan de comidas de un residente. Se requiere la autorización de un gerente.',
  'Your family access is not active yet. The facility records a resident consent before a family account can see menus, book meals, or send preferences. Please ask the dining team — once consent is recorded, this screen opens.': 'Su acceso familiar aún no está activo. El centro registra un consentimiento del residente antes de que una cuenta familiar pueda ver menús, reservar comidas o enviar preferencias. Pregunte al equipo del comedor — en cuanto se registre el consentimiento, esta pantalla se abrirá.',
  'A dish chosen for the resident conflicts with their dietary record, so this booking cannot be saved. Please choose a different dish — the dining team can help.': 'Un plato elegido para el residente entra en conflicto con su registro dietético, así que esta reserva no se puede guardar. Elija otro plato — el equipo del comedor puede ayudarle.',
  'Email or password is not correct.': 'El correo o la contraseña no son correctos.',
  'Family sign in required.': 'Es necesario iniciar sesión como familiar.',
  'That invite is not valid — it may have expired, already been used, or been withdrawn. Ask the dining team for a new invite.': 'Esa invitación no es válida — puede haber vencido, ya haberse usado o haber sido retirada. Pida una nueva invitación al equipo del comedor.',
  'You can only book for the resident linked to your account.': 'Solo puede reservar para el residente vinculado a su cuenta.',
  'Choose at least one dish — for the resident, for a guest, or both.': 'Elija al menos un plato — para el residente, para un invitado, o para ambos.',
  'That dish is already on the ticket.': 'Ese plato ya está en el ticket.',
  'The substitute dish no longer exists.': 'El plato sustituto ya no existe.',
  'There is no recorded status change to undo on this order.': 'No hay ningún cambio de estado registrado para deshacer en este pedido.',
  'The last change on this order was itself an undo — it cannot be undone.': 'El último cambio en este pedido ya fue un deshacer — no se puede deshacer.',
};
function t(key) {
  const dict = I18N[state.lang] || I18N.en;
  return dict[key] || I18N.en[key] || key;
}
function localizeError(message) {
  if (state.lang === 'es' && ERR_ES[message]) return ERR_ES[message];
  return message;
}
function applyLang() {
  const dict = I18N[state.lang] || I18N.en;
  document.querySelectorAll('[data-i18n]').forEach((el) => { if (dict[el.dataset.i18n]) el.textContent = dict[el.dataset.i18n]; });
  $('lang-toggle').textContent = state.lang === 'en' ? 'ES' : 'EN';
  document.documentElement.lang = state.lang === 'es' ? 'es' : 'en';
  renderKdsSoundToggle();
  renderPendingIndicator();
  renderSpeakToggle();
}

// Wave 9: large-text mode for resident-facing surfaces (kiosk /
// in-room self-ordering and, via the same stored preference, the
// dining-room board). It is a display preference only — persisted per
// device in localStorage, like the language choice — and it scales
// the resident surfaces without changing staff workflows.
function applyLargeText() {
  document.body.classList.toggle('large-text', state.largeText);
  const btn = $('text-toggle');
  if (btn) btn.textContent = state.largeText ? 'A− Regular text' : 'A+ Large text';
}
// ---------------- Phase 4: kiosk read-aloud (RD-169) ----------------
// speechSynthesis only — no external text-to-speech service, no
// network, nothing recorded. The toggle lives on the kiosk screen
// and persists per device. Speaking follows the interface language:
// the EN/ES toggle switches the utterance language (and the chosen
// voice) with the text. Browsers may refuse speech before the first
// tap on the device; the kiosk's first tap is the resident picking
// their name, and outcomes are spoken after taps, so this stays
// within those policies in practice.
function speak(text) {
  if (!state.speak || !text) return;
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    const u = new SpeechSynthesisUtterance(String(text));
    const want = state.lang === 'es' ? 'es' : 'en';
    u.lang = state.lang === 'es' ? 'es-ES' : 'en-US';
    const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
    const voice = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(want));
    if (voice) u.voice = voice;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  } catch { /* speech is an aid, never a blocker */ }
}
function renderSpeakToggle() {
  const btn = $('self-speak');
  if (!btn) return;
  btn.setAttribute('aria-pressed', state.speak ? 'true' : 'false');
  btn.textContent = `${state.speak ? '🔊' : '🔇'} ${t('kiosk_speak')}`;
  btn.title = state.speak ? t('kiosk_speak_on') : t('kiosk_speak_off');
}
// Wave 9: skeleton loading rows in the design system's shapes, shown
// while a screen's first data is in flight (never as fake content).
function skeletonRows(n = 3) {
  return `<div class="skeleton-wrap" aria-hidden="true">${'<div class="skeleton-row"><span class="sk sk-block"></span><span class="sk sk-line"></span></div>'.repeat(n)}</div>`;
}

async function api(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(localizeError(data.error || `Request failed (${res.status})`)); err.status = res.status; err.data = data; throw err; }
  return data;
}
// Phase 1 (RD-139): date rendering that can never print "Invalid
// Date" — the My Account session list once rendered a field the API
// does not send. Unknown or unparseable values render as an em dash.
function fmtDateTime(v) {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  const tz = state.settings && state.settings.timezone;
  try { return d.toLocaleString(undefined, tz ? { timeZone: tz } : {}); }
  catch { return d.toLocaleString(); }
}
// Phase 1 (RD-128): the shared allergen list comes from the API —
// the client keeps no second copy of it.
async function ensureAllergens() {
  if (!state.allergens) {
    try { state.allergens = (await api('/allergens')).allergens || []; }
    catch { state.allergens = []; }
  }
  return state.allergens;
}
function allergenName(a) { return state.lang === 'es' ? a.es : a.en; }

// ---------------- Phase 3: offline drafts + pending sends (RD-166) --
// The rules, kept exactly: an order counts as sent ONLY when the
// server confirms it. If the connection drops mid-send, the send is
// recorded on this device as PENDING — shown as "Not sent" — and a
// retry reuses the SAME client_key, so the server can only ever
// create one order for it (RD-158). Drafts (a party being built)
// persist on the device and are offered back after a restart; a
// draft is restored as a draft, never auto-sent.
function newClientKey() {
  const rand = (window.crypto && crypto.randomUUID)
    ? crypto.randomUUID().replace(/-/g, '')
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`;
  return `ck_${rand}`.slice(0, 60);
}
function loadPendingSends() {
  try { const rows = JSON.parse(storeGet('rd-pending-sends', '[]')); return Array.isArray(rows) ? rows : []; }
  catch { return []; }
}
function savePendingSends(rows) { storeSet('rd-pending-sends', JSON.stringify(rows)); }
function addPendingSend(rec) {
  const rows = loadPendingSends().filter((r) => r.client_key !== rec.client_key);
  rows.push(rec);
  savePendingSends(rows);
  renderPendingIndicator();
}
function removePendingSend(clientKey) {
  savePendingSends(loadPendingSends().filter((r) => r.client_key !== clientKey));
  renderPendingIndicator();
}
function renderPendingIndicator() {
  const btn = $('pending-btn');
  const rows = loadPendingSends();
  if (btn) {
    btn.hidden = rows.length === 0;
    btn.textContent = `⏳ ${t('pending_sends')}: ${rows.length}`;
  }
  const net = $('net-indicator');
  if (net) {
    net.hidden = false;
    net.textContent = state.online ? `● ${t('online')}` : `● ${t('offline')}`;
    net.classList.toggle('is-offline', !state.online);
  }
}
function isNetworkError(e) {
  // api() marks HTTP failures with a status; a fetch that never got
  // an answer (airplane mode, dead Wi-Fi) has none.
  return !e || e.status === undefined;
}
function saveDraft() {
  if (!state.party) { storeSet('rd-draft', ''); return; }
  try {
    storeSet('rd-draft', JSON.stringify({
      party: state.party, cart: state.cart,
      orderType: ($('order-type') && $('order-type').value) || 'dine_in',
      saved_at: new Date().toISOString(),
    }));
  } catch { /* storage refused — the in-memory order still works */ }
}
function loadDraft() {
  try { const raw = storeGet('rd-draft', ''); const d = raw ? JSON.parse(raw) : null; return d && d.party && Array.isArray(d.cart) ? d : null; }
  catch { return null; }
}
function clearDraft() { storeSet('rd-draft', ''); state.sendKey = null; state.sendKeySig = null; }
/** The idempotency key for the current cart — stable across an
 *  override retry of the same send, fresh when the cart changes. */
function sendKeyForCart() {
  const sig = JSON.stringify(state.cart.map((c) => [c.seat_id, c.menu_item_id, c.quantity, c.course || 1]));
  if (!state.sendKey || state.sendKeySig !== sig) {
    state.sendKey = newClientKey();
    state.sendKeySig = sig;
  }
  return state.sendKey;
}
async function retryPendingSend(rec) {
  const path = rec.kind === 'self' ? '/self-orders' : '/orders';
  const sent = await api(path, { method: 'POST', body: rec.payload });
  removePendingSend(rec.client_key);
  return sent;
}
async function openPendingPanel() {
  const rows = loadPendingSends();
  const bodyHtml = rows.length ? rows.map((r) => `<div class="result-row"><div><strong>⏳ ${esc(t('not_sent'))}</strong> — ${esc(r.label || '')}<br><span class="muted">${esc(fmtDateTime(r.at))} · ${esc(t('send_saved_pending'))}</span></div>
    <span><button class="btn small primary" data-pending-retry="${esc(r.client_key)}">${esc(t('retry_send'))}</button> <button class="btn small" data-pending-discard="${esc(r.client_key)}">${esc(t('discard'))}</button></span></div>`).join('')
    : `<p class="muted">${esc(t('pending_none'))}</p>`;
  await openDialog({ title: t('pending_sends'), bodyHtml, actions: [{ id: 'close', label: t('close'), cls: 'primary' }] });
}
function closeTopDialog() {
  const btn = document.querySelector('#dlg-root [data-dlg-action]');
  if (btn) btn.click();
}
document.addEventListener('click', async (ev) => {
  const retryBtn = ev.target.closest ? ev.target.closest('[data-pending-retry]') : null;
  const discardBtn = ev.target.closest ? ev.target.closest('[data-pending-discard]') : null;
  if (discardBtn) {
    removePendingSend(discardBtn.dataset.pendingDiscard);
    closeTopDialog();
    openPendingPanel();
    return;
  }
  if (!retryBtn) return;
  const rec = loadPendingSends().find((r) => r.client_key === retryBtn.dataset.pendingRetry);
  if (!rec) return;
  retryBtn.disabled = true;
  try {
    const sent = await retryPendingSend(rec);
    closeTopDialog();
    toast(t('order_sent'));
    if (sent && sent.cautions && sent.cautions.length) {
      toast(`${t('cautions_recorded')} ${sent.cautions[0].item_name}`, 'info', 7000);
    }
    if (rec.kind === 'table' && state.party && rec.payload.party_id === state.party.id) {
      state.cart = []; state.party = null; state.seats = [];
      clearDraft();
      $('order-card').hidden = true; renderSeats();
      document.querySelector('[data-tab="home"]').click(); loadServerHome();
    }
    if (rec.kind === 'self') {
      state.selfCart = [];
      if (state.selfKey === rec.client_key) state.selfKey = null;
      renderSelfReview();
      $('self-msg').textContent = t('order_sent');
    }
  } catch (e) {
    if (isNetworkError(e)) { toast(`${t('not_sent')} — ${t('offline')}`, 'error'); retryBtn.disabled = false; }
    else {
      // A definitive server answer ends the pending state: a block
      // goes back through the normal override flow (with the SAME
      // key, so the override send cannot duplicate either),
      // anything else is shown as the error it is.
      removePendingSend(rec.client_key);
      closeTopDialog();
      if (e.status === 422 && e.data && e.data.blocked && rec.kind === 'table') {
        state.lastBlocked = e.data.blocked;
        state.overrideKey = rec.client_key;
        $('override-detail').innerHTML = e.data.blocked.map((b) => `<p><strong>Seat ${b.seat_number} — ${esc(b.item_name)}</strong><br>${b.conflicts.map((c) => esc(c.detail)).join('<br>')}</p>`).join('');
        $('override-reason').value = '';
        $('override-modal').hidden = false;
      } else { toast(e.message, 'error'); }
    }
  }
});
window.addEventListener('online', () => { state.online = true; renderPendingIndicator(); pollLive(); });
window.addEventListener('offline', () => { state.online = false; renderPendingIndicator(); });

// ---------------- Phase 2: IDDSI + safety levels (RD-147/RD-148) --
// The IDDSI scales and the manager-confirmed legacy mappings come
// from the API (GET /iddsi/mappings) — the client keeps no second
// copy. The mappings feed the viewkit assessItem mirror so the
// order screen shows the same green/yellow/red the server will
// return; the server remains the final word.
function normMapKey(v) { return String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, ' '); }
async function ensureIddsi(force = false) {
  if (!state.iddsiData || force) {
    try { state.iddsiData = await api('/iddsi/mappings'); } catch { state.iddsiData = null; }
  }
  const maps = { food: {}, liquid: {} };
  if (state.iddsiData) {
    for (const r of state.iddsiData.food || []) if (r.iddsi_level != null) maps.food[normMapKey(r.legacy_value)] = r.iddsi_level;
    for (const r of state.iddsiData.liquid || []) if (r.iddsi_level != null) maps.liquid[normMapKey(r.legacy_value)] = r.iddsi_level;
  }
  state.iddsiMappings = maps;
  return state.iddsiData;
}
function iddsiLabel(kind, level) {
  if (level == null || !state.iddsiData) return '';
  const list = kind === 'drink' ? state.iddsiData.drink_levels : state.iddsiData.food_levels;
  const row = (list || []).find((l) => l.level === level);
  if (!row) return '';
  return `IDDSI ${row.level} — ${state.lang === 'es' ? row.es : row.en}`;
}
function iddsiOptions(kind, selected) {
  if (!state.iddsiData) return `<option value="">${esc(t('iddsi_not_set'))}</option>`;
  const list = kind === 'drink' ? state.iddsiData.drink_levels : state.iddsiData.food_levels;
  return `<option value=""${selected == null ? ' selected' : ''}>${esc(t('iddsi_not_set'))}</option>`
    + (list || []).map((l) => `<option value="${l.level}"${selected === l.level ? ' selected' : ''}>IDDSI ${l.level} — ${esc(state.lang === 'es' ? l.es : l.en)}</option>`).join('');
}
// The three safety levels as a labeled chip — text, never color alone.
function levelChip(level) {
  const label = level === 'red' ? t('safety_blocked') : level === 'yellow' ? t('safety_caution') : t('safety_safe');
  return `<span class="safety-chip safety-${level}">${esc(label)}</span>`;
}
function iddsiDishOptions(selected) {
  if (!state.iddsiData) return `<option value="">${esc(t('iddsi_not_set'))}</option>`;
  const opt = (l) => `<option value="${l.level}"${selected === l.level ? ' selected' : ''}>IDDSI ${l.level} — ${esc(state.lang === 'es' ? l.es : l.en)}</option>`;
  return `<option value=""${selected == null ? ' selected' : ''}>${esc(t('iddsi_not_set'))}</option><optgroup label="Food">${(state.iddsiData.food_levels || []).map(opt).join('')}</optgroup><optgroup label="Drinks">${(state.iddsiData.drink_levels || []).map(opt).join('')}</optgroup>`;
}
// Phase 2 (RD-152): the full resident profile — photo, apartment,
// usual table + seat, diet summary with its reviewed state, mobility
// needs, favorites, and the resident's real order history. Managers
// edit mobility / usual table / usual seat here; dietary edits stay
// in the dietary form.
async function openProfile(residentId) {
  const r = await api(`/residents/${residentId}`).catch(() => null);
  if (!r) { toast('Resident not found.', 'error'); return; }
  await ensureMenuAll();
  await ensureIddsi();
  const d = r.dietary;
  const isMgr = state.me && state.me.role === 'manager';
  const favNames = (r.favorites || []).map((f) => {
    const m = (state.menuAll || []).find((x) => x.id === f.menu_item_id);
    return m ? m.name : null;
  }).filter(Boolean);
  const dietHtml = !d
    ? `<p><span class="badge caution">${esc(t('not_reviewed'))}</span></p>`
    : `<p>${dietaryBadges(r)}</p>
       <p class="muted">${esc(t('diet_type_label'))}: ${esc(d.diet_type || 'regular')} · ${esc(t('texture_label'))}: ${esc(d.texture || 'regular')}${d.liquid_thickness ? ` · ${esc(t('liquid_label'))}: ${esc(d.liquid_thickness)}` : ''}${d.fluid_limit ? ` · ${esc(t('fluid_label'))}: ${esc(d.fluid_limit)}` : ''}${d.dislikes ? ` · ${esc(t('dislikes_label'))}: ${esc(d.dislikes)}` : ''}${d.other_restrictions ? ` · ${esc(d.other_restrictions)}` : ''}</p>
       <p class="muted">${d.reviewed_at ? `${esc(t('reviewed_by'))} ${esc(d.reviewed_by_name || '')} · ${esc(fmtDateTime(d.reviewed_at))}` : esc(t('not_reviewed'))}</p>`;
  const hist = (r.order_history || []).length
    ? r.order_history.map((h) => `<div class="result-row"><div><strong>${esc(fmtDateTime(h.sent_at))}</strong> · ${esc(h.meal_period || '')} · ${esc(h.status)}</div><div>${h.items.map((it) => `${esc(it.item_name)} ${levelChip(it.safety_level || 'green')}`).join('<br>')}</div></div>`).join('')
    : `<p class="muted">${esc(t('no_orders_yet'))}</p>`;
  const tables = isMgr ? await api('/tables').catch(() => []) : [];
  openDialog({
    title: `${t('profile')} — ${r.first_name} ${r.last_name}`,
    wide: true,
    bodyHtml: `
      ${r.photo_data_url ? `<img class="profile-photo" src="${r.photo_data_url}" alt="${esc(t('photo_for'))} ${esc(r.first_name)} ${esc(r.last_name)}">` : ''}
      <p><strong>Apt ${esc(r.apartment_number)}</strong>${r.usual_table_label ? ` · ${esc(t('usual_table_label'))}: ${esc(r.usual_table_label)}${r.usual_seat ? ` · ${esc(t('usual_seat_label'))} ${r.usual_seat}` : ''}` : ''}</p>
      ${r.mobility_needs ? `<p><strong>${esc(t('mobility_label'))}:</strong> ${esc(r.mobility_needs)}</p>` : ''}
      ${r.preference_notes ? `<p class="muted">Prefers: ${esc(r.preference_notes)}</p>` : ''}
      ${r.care_notes ? `<p class="muted">${esc(r.care_notes)}</p>` : ''}
      <h3>${esc(t('diet_summary'))}</h3>
      ${dietHtml}
      <h3>${esc(t('favorites_label'))}</h3>
      <p>${favNames.length ? esc(favNames.join(' · ')) : `<span class="muted">—</span>`}</p>
      ${isMgr ? `<h3>${esc(t('mobility_label'))} · ${esc(t('usual_table_label'))}</h3>
      <div class="row"><label>${esc(t('mobility_label'))} <input id="pf-mobility" value="${esc(r.mobility_needs || '')}" placeholder="${esc(t('mobility_ph'))}"></label>
      <label>${esc(t('usual_table_label'))} <select id="pf-table"><option value="">—</option>${tables.map((tb) => `<option value="${tb.id}"${r.usual_table_id === tb.id ? ' selected' : ''}>${esc(tb.label)}</option>`).join('')}</select></label>
      <label>${esc(t('usual_seat_label'))} <input id="pf-seat" type="number" min="1" step="1" value="${r.usual_seat != null ? r.usual_seat : ''}"></label></div>
      <button class="btn primary" id="pf-save" type="button">${esc(t('save'))}</button> <span id="pf-msg" class="muted" role="status"></span>` : ''}
      <h3>${esc(t('order_history'))}</h3>
      ${hist}`,
    actions: [{ label: t('close') }],
  });
  if (isMgr) {
    $('pf-save').addEventListener('click', async () => {
      try {
        await api(`/residents/${r.id}`, { method: 'PATCH', body: { mobility_needs: $('pf-mobility').value, usual_table_id: $('pf-table').value || null, usual_seat: $('pf-seat').value === '' ? null : Number($('pf-seat').value) } });
        $('pf-msg').textContent = t('saved');
        toast(t('saved'));
      } catch (e) { $('pf-msg').textContent = e.message; }
    });
  }
}
function bindProfileButtons() {
  document.querySelectorAll('[data-profile]').forEach((b) => {
    if (b.dataset.boundProfile) return;
    b.dataset.boundProfile = '1';
    b.addEventListener('click', () => openProfile(b.dataset.profile));
  });
}

// ---------------- Phase 1: in-app dialogs & toasts (RD-129) --------
// Every interaction that used a browser dialog now goes through this
// one modal system: focus moves into the dialog on open, Tab stays
// inside it, Escape closes it, and focus returns to the opener.
// Toasts carry the one-line confirmations and errors.
function toast(message, kind = 'info', ms = 4500) {
  const root = $('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast${kind === 'error' ? ' error' : ''}`;
  el.innerHTML = `<span>${esc(message)}</span><button type="button" aria-label="${esc(t('close'))}">✕</button>`;
  el.querySelector('button').addEventListener('click', () => el.remove());
  root.appendChild(el);
  setTimeout(() => { if (el.isConnected) el.remove(); }, ms);
}
function openDialog({ title, bodyHtml, actions, onAction, wide }) {
  const root = $('dlg-root');
  const opener = document.activeElement;
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'dlg-backdrop';
    backdrop.innerHTML = `<div class="dlg-card" role="dialog" aria-modal="true" aria-label="${esc(title)}" ${wide ? 'style="max-width:760px"' : ''}>
      <h2>${esc(title)}</h2><div class="dlg-body">${bodyHtml}</div>
      <div class="dlg-actions">${(actions || [{ id: 'ok', label: t('dlg_ok'), cls: 'primary' }]).map((a) => `<button type="button" class="btn ${a.cls || ''}" data-dlg-action="${esc(a.id)}">${esc(a.label)}</button>`).join('')}</div></div>`;
    root.appendChild(backdrop);
    const card = backdrop.querySelector('.dlg-card');
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      if (opener && opener.focus) opener.focus();
      resolve(result);
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') { ev.preventDefault(); finish(null); return; }
      if (ev.key === 'Tab') {
        const focusables = [...card.querySelectorAll('button, input, select, textarea, [tabindex]')].filter((el) => !el.disabled && el.offsetParent !== null);
        if (!focusables.length) return;
        const first = focusables[0]; const last = focusables[focusables.length - 1];
        if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
        else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    backdrop.addEventListener('mousedown', (ev) => { if (ev.target === backdrop) finish(null); });
    card.querySelectorAll('[data-dlg-action]').forEach((btn) => btn.addEventListener('click', async () => {
      const id = btn.dataset.dlgAction;
      if (onAction) {
        const keep = await onAction(id, card);
        if (keep === false) return; // validation failed — stay open
      }
      finish(id);
    }));
    const firstInput = card.querySelector('input, select, textarea');
    (firstInput || card.querySelector('[data-dlg-action]')).focus();
  });
}
async function dlgConfirm(message, { title = '', confirmLabel = null, danger = false } = {}) {
  const res = await openDialog({
    title: title || t('dlg_ok'),
    bodyHtml: `<p>${esc(message)}</p>`,
    actions: [
      { id: 'yes', label: confirmLabel || t('dlg_ok'), cls: danger ? 'danger' : 'primary' },
      { id: 'no', label: t('cancel'), cls: '' },
    ],
  });
  return res === 'yes';
}
async function dlgPrompt({ title, label, value = '', placeholder = '' }) {
  let result = null;
  await openDialog({
    title,
    bodyHtml: `<label>${esc(label)} <input id="dlg-prompt-input" value="${esc(value)}" placeholder="${esc(placeholder)}"></label>`,
    actions: [
      { id: 'ok', label: t('dlg_ok'), cls: 'primary' },
      { id: 'cancel', label: t('cancel'), cls: '' },
    ],
    onAction: (id, card) => { if (id === 'ok') result = card.querySelector('#dlg-prompt-input').value; },
  });
  return result;
}
// Wave 11: in-flight affordance for the buttons whose request gates a
// whole screen (sign-in, Send). A slow response must never look like
// a dead tap: the button disables and says what it is doing until the
// request settles, then its original label is restored either way.
function setBusy(btn, busy, busyLabel) {
  if (!btn) return;
  if (busy) {
    if (btn.dataset.label === undefined) btn.dataset.label = btn.textContent;
    btn.disabled = true;
    if (busyLabel) btn.textContent = busyLabel;
  } else {
    btn.disabled = false;
    if (btn.dataset.label !== undefined) { btn.textContent = btn.dataset.label; delete btn.dataset.label; }
  }
}
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// Wave 7: inline SVG icon set for the main actions (stroke icons, no
// external assets, inherit currentColor).
const ICONS = {
  orders: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  covers: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3 2.8-4.5 5.5-4.5S13.9 16 14.5 19"/><path d="M16 5.4a3.2 3.2 0 0 1 0 5.9M17.8 14.9c1.6.7 2.5 2 2.8 4.1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  alert: '<path d="M12 4 2.8 20h18.4z"/><path d="M12 10v4.2"/><circle cx="12" cy="17" r=".4" fill="currentColor"/>',
  ticket: '<path d="M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2.2a2.8 2.8 0 0 0 0 5.6V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2.2a2.8 2.8 0 0 0 0-5.6z"/><path d="M13 6v2M13 11v2M13 16v2"/>',
  print: '<path d="M7 8V4h10v4"/><rect x="4" y="8" width="16" height="8" rx="2"/><path d="M7 13h10v7H7z"/>',
  send: '<path d="M21 3 10.5 13.5"/><path d="M21 3 14 21l-3.5-7.5L3 10z"/>',
  board: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4M7 9h6M7 12.5h10"/>',
  puzzle: '<path d="M10 4a2.5 2.5 0 0 1 5 0v1h4a1 1 0 0 1 1 1v4h-1a2.5 2.5 0 0 0 0 5h1v4a1 1 0 0 1-1 1h-4v-1a2.5 2.5 0 0 0-5 0v1H6a1 1 0 0 1-1-1v-4h1a2.5 2.5 0 0 0 0-5H5V6a1 1 0 0 1 1-1h4z"/>',
  check: '<path d="M4.5 12.5 10 18 19.5 6.5"/>',
};
function icon(name) {
  return `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}
// Wave 7: optional-module state, delivered by GET /settings (the server
// expands it to booleans). Interface modules remove their controls when
// off; server modules are refused by the API as well.
function feat(id) {
  return !state.settings || !state.settings.features || state.settings.features[id] !== false;
}
function applyFeatures() {
  const voiceBtn = $('voice-btn'); if (voiceBtn) voiceBtn.style.display = feat('voice_ordering') ? '' : 'none';
  const langBtn = $('lang-toggle'); if (langBtn) langBtn.style.display = feat('spanish_toggle') ? '' : 'none';
  if (!feat('spanish_toggle') && state.lang !== 'en') { state.lang = 'en'; storeSet('rd-lang', 'en'); applyLang(); }
  const stationLabel = $('kds-station-label'); if (stationLabel) stationLabel.style.display = feat('station_routing') ? '' : 'none';
  const typeSel = $('order-type');
  if (typeSel) { const opt = typeSel.querySelector('option[value="in_room"]'); if (opt) opt.hidden = !feat('in_room_delivery'); if (!feat('in_room_delivery')) typeSel.value = 'dine_in'; }
  const selfMode = $('self-mode');
  if (selfMode) { const opt = selfMode.querySelector('option[value="in_room"]'); if (opt) opt.hidden = !feat('in_room_delivery'); if (!feat('in_room_delivery')) selfMode.value = 'kiosk'; }
  const selfOff = $('self-disabled');
  if (selfOff) {
    const off = !feat('self_order_kiosk');
    selfOff.hidden = !off;
    for (const id of ['self-search', 'self-results', 'self-builder']) { const el = $(id); if (el) el.style.display = off ? 'none' : ''; }
    const row = document.querySelector('#view-self .row'); if (row) row.style.display = off ? 'none' : '';
    const note = document.querySelector('#view-self [data-i18n="self_note"]'); if (note) note.style.display = off ? 'none' : '';
  }
}
function celebrationBadges(r) {
  let out = '';
  if (r.celebration && r.celebration.birthday_today) out += ' <span class="badge party">🎂 Birthday today</span>';
  if (r.celebration && r.celebration.anniversary_today) out += ' <span class="badge party">💐 Anniversary today</span>';
  return out;
}
function dietaryBadges(r) {
  // Phase 2 (RD-149): a resident with no dietary record — or one
  // never reviewed — is "Not reviewed", never silently safe.
  const d = r.dietary;
  if (!d) return ` <span class="badge caution">${esc(t('not_reviewed'))}</span>`;
  let out = '';
  if (!d.reviewed_at) out += ` <span class="badge caution">${esc(t('not_reviewed'))}</span>`;
  if (d.allergies && d.allergies.length) out += ` <span class="badge allergy">⚠ Allergy: ${esc(d.allergies.join(', '))}</span>`;
  if (d.diet_type && d.diet_type !== 'regular') out += ` <span class="badge diet">${esc(d.diet_type)}</span>`;
  if (d.texture && d.texture !== 'regular') out += ` <span class="badge diet">${esc(d.texture)}</span>`;
  const foodLabel = iddsiLabel('food', d.iddsi_food_level);
  if (foodLabel) out += ` <span class="badge diet">${esc(foodLabel)}</span>`;
  const drinkLabel = iddsiLabel('drink', d.iddsi_drink_level);
  if (drinkLabel) out += ` <span class="badge diet">${esc(drinkLabel)}</span>`;
  if (d.alcohol_allowed === false) out += ' <span class="badge allergy">No alcohol</span>';
  return out;
}

// Wave 8: original stroke-art tiles per menu category (no imagery is
// hotlinked or copied; these are drawn for ResiDine).
const CAT_ART = {
  'entrée': '<path d="M4 17a8 6.5 0 0 1 16 0z"/><path d="M2.5 18.5h19"/><path d="M9 7.5c1-1.2 1-2.2 0-3.4M12.5 7c1-1.2 1-2.2 0-3.4M16 7.5c1-1.2 1-2.2 0-3.4"/>',
  starter: '<path d="M4 11h16a8 8 0 0 1-16 0z"/><path d="M7 7.5c1.5-1.8 3.5-2.5 5-1.5C13 4.6 15 4 16.5 5c-.3 1.8-1.7 3-3.5 3.2"/>',
  side: '<path d="M5 10l2.5 9h9L19 10"/><path d="M8.5 10l1-5M12.5 10V4.5M16.5 10l-1-5"/>',
  beverage: '<path d="M6 4h11l-1.2 16h-8.6z"/><path d="M6.8 9h9.6M14 4l2.5-1.8"/>',
  alcohol: '<path d="M6 3.5h12c0 4.5-2.4 7-6 7S6 8 6 3.5z"/><path d="M12 10.5V19M8.5 20.5h7M6.2 6.5h11.6"/>',
  dessert: '<path d="M5 20.5h14M6.5 20.5a5.5 5.5 0 0 1 11 0"/><path d="M12 15V12.5"/><circle cx="12" cy="10.5" r="1.6"/><path d="M12 8.9c.3-1.3 1.2-2 2.5-2.2-.2 1.3-1 2.1-2.5 2.2z"/>',
};
function miArt(category) {
  const cat = String(category || '').toLowerCase();
  const cls = CAT_ART[cat] ? `cat-${cat}` : 'cat-default';
  const art = CAT_ART[cat] || CAT_ART['entrée'];
  return `<span class="mi-art ${cls}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${art}</svg></span>`;
}
function menuItemCard(i, attrs) {
  // Phase 3 (RD-157): a dish photo replaces the category art where
  // one exists; no photo keeps the art — never a broken image.
  const visual = i.photo_data_url ? `<img class="mi-photo" src="${esc(i.photo_data_url)}" alt="" loading="lazy">` : miArt(i.category);
  return `<button class="menu-item ${i.is_86d || !i.available ? 'is86' : ''}" ${attrs} ${i.is_86d || !i.available ? 'disabled' : ''}>${visual}<span class="mi-body"><span class="mi-name">${esc(i.name)}</span><small>${esc(i.category)}${i.allergen_tags.length ? ` · contains: ${esc(i.allergen_tags.join(', '))}` : ''}${i.is_86d ? ' · 86 (sold out)' : ''}</small></span><span class="mi-price">${money(i.price_cents)}</span></button>`;
}

// Wave 8: resident profile cards — search results read like people
// profiles (initial avatar, apartment, warning-color dietary badges,
// "the usual" visible), not table rows.
function avatarHtml(r) {
  const name = `${r.first_name || ''} ${r.last_name || ''}`;
  return `<span class="avatar" style="background:${ResiView.avatarColor(name)}" aria-hidden="true">${esc(ResiView.initials(r.first_name, r.last_name))}</span>`;
}
function usualLine(r) {
  const favs = (r && r.favorites) || [];
  if (!favs.length) return '';
  const names = favs.map((f) => {
    const item = (state.menuAll || []).find((m) => m.id === f.menu_item_id);
    return item ? item.name : null;
  }).filter(Boolean);
  const label = names.length ? names.join(' · ') : `${favs.length} favorite(s) saved`;
  return `<div class="pc-usual">★ <strong>The usual:</strong> ${esc(label)}</div>`;
}
async function ensureMenuAll() {
  if (!state.menuAll) state.menuAll = await api('/menu').catch(() => []);
  return state.menuAll;
}
function residentCard(r, actionsHtml) {
  return `<div class="profile-card rise">${avatarHtml(r)}<div class="pc-main">
    <div class="pc-name">${esc(r.first_name)} ${esc(r.last_name)} <span class="apt">Apt ${esc(r.apartment_number)}</span>${r.has_photo ? ' <span class="badge">📷 Photo on file</span>' : ''}${celebrationBadges(r)}${dietaryBadges(r)}</div>
    ${r.plan ? `<div class="pc-sub">Meal plan: ${esc(r.plan.plan_name)} — balance ${esc(r.plan.balance_display)}</div>` : ''}
    ${r.preference_notes ? `<div class="pc-sub">Prefers: ${esc(r.preference_notes)}</div>` : ''}
    ${r.care_notes ? `<div class="pc-sub">${esc(r.care_notes)}</div>` : ''}
    ${usualLine(r)}
    </div><div class="pc-actions">${actionsHtml || ''}</div></div>`;
}

// ---------------- Boot / auth ----------------
async function boot() {
  // Wave 11: settings and session are independent — fetch them in
  // parallel instead of one after the other, and let each land when
  // it lands. Outcomes are unchanged: settings failure is retried
  // after login; a missing session shows the sign-in screen.
  const [settingsRes, meRes] = await Promise.allSettled([api('/settings'), api('/me')]);
  if (settingsRes.status === 'fulfilled') {
    state.settings = settingsRes.value;
    if (state.settings.demo_data) $('demo-banner').hidden = false;
  }
  if (meRes.status === 'fulfilled') {
    state.me = meRes.value;
    showApp();
  } else {
    // Phase 4: no staff session — a family session may still be
    // live on this device. The two are checked separately, always.
    const fam = await api('/family/me').catch(() => null);
    if (fam) { state.fam = fam; showFamily(); }
    else { showLogin(); checkSetup(); }
  }
  // Phase 4: an invite link lands on the login screen with its
  // code in the address — prefill the invite form from it.
  try {
    const inv = new URLSearchParams(location.search).get('invite');
    if (inv && $('fam-invite-code')) $('fam-invite-code').value = inv;
  } catch { /* a malformed address never blocks sign-in */ }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
function showLogin() {
  $('boot-loading').hidden = true;
  document.body.classList.remove('kiosk-mode');
  $('view-login').hidden = false; $('view-server').hidden = true; $('view-kitchen').hidden = true; $('view-manager').hidden = true; $('view-self').hidden = true; $('view-account').hidden = true;
  const famView = $('view-family'); if (famView) famView.hidden = true;
  $('view-switcher').hidden = true; $('owner-guard').hidden = true;
  $('signout').hidden = true; $('account-btn').hidden = true; $('demo-badge').hidden = true; $('who').textContent = '';
  state.challengeToken = null;
  $('totp-box').hidden = true; $('login-box').hidden = false;
}
// Phase 1 (RD-132): the three staff surfaces are separate views —
// exactly one is visible at a time. Managers (and the read-only demo
// visitor, for exploration) switch between them; every other role
// is locked to its own view here in the client, and the API keeps
// enforcing the same boundaries server-side.
const ROLE_VIEWS = {
  server: ['server'], kitchen: ['kitchen'], kiosk: ['self'],
  manager: ['server', 'kitchen', 'manager'], demo: ['server', 'kitchen', 'manager'],
};
function defaultViewFor(role) {
  if (role === 'manager') return 'manager';
  if (role === 'kitchen') return 'kitchen';
  if (role === 'kiosk') return 'self';
  return 'server';
}
function showView(name) {
  if (!state.me) return;
  const allowed = ROLE_VIEWS[state.me.role] || ['server'];
  if (!allowed.includes(name)) name = defaultViewFor(state.me.role);
  state.activeView = name;
  for (const v of ['server', 'kitchen', 'manager', 'self']) {
    const el = $(`view-${v}`);
    if (el) el.hidden = v !== name;
  }
  // Phase 4 (RD-168): kiosk mode is on exactly while the self-order
  // surface is on screen — large photos, ≥64px targets, big type.
  document.body.classList.toggle('kiosk-mode', name === 'self');
  if (name === 'self') renderSpeakToggle();
  $('view-account').hidden = true;
  document.querySelectorAll('#view-switcher .vs-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  if (name === 'server') { loadServerHome(); loadTables(); }
  if (name === 'kitchen') loadKitchen();
  if (name === 'manager') loadManagerHome();
}
function showApp() {
  $('view-login').hidden = true; $('boot-loading').hidden = true; $('signout').hidden = false;
  $('who').textContent = `${state.me.full_name} · ${state.me.role}`;
  const role = state.me.role;
  // Wave 15: the demo visitor explores the same screens read-only
  // (the server refuses every change it tries). Its nav is trimmed
  // to the exploration surface and it carries a read-only badge.
  const isDemo = role === 'demo';
  $('demo-badge').hidden = !isDemo;
  $('account-btn').hidden = isDemo;
  $('view-switcher').hidden = !(role === 'manager' || isDemo);
  document.querySelectorAll('#view-server .tab').forEach((tb) => { tb.hidden = isDemo && ['party', 'preorders', 'handover'].includes(tb.dataset.tab); });
  document.querySelectorAll('#view-manager .tab').forEach((tb) => { tb.hidden = isDemo && ['staff', 'cycles', 'plans', 'preorders', 'features', 'settings', 'family'].includes(tb.dataset.mtab); });
  const kds86 = $('kds-86');
  if (kds86 && kds86.closest('.card')) kds86.closest('.card').hidden = isDemo;
  applyFeatures();
  // Phase 2: the IDDSI scales + mappings feed the order screen's
  // safety mirror — load them with the session.
  ensureIddsi();
  showView(state.activeView && (ROLE_VIEWS[role] || []).includes(state.activeView) ? state.activeView : defaultViewFor(role));
  renderOwnerGuard();
  // Phase 3 (RD-162/RD-166): the live poller starts with the
  // session, the connection/pending indicators render, and an
  // unsent on-device draft is offered back — once per session.
  renderPendingIndicator();
  startLivePoller();
  maybeOfferDraftRestore();
}
// Phase 3 (RD-166): offer a saved on-device draft back to its
// server. The party is re-read from the API first — if it was sent
// while this device was away, there is nothing to resume and the
// draft is dropped, never double-built.
async function maybeOfferDraftRestore() {
  if (state.draftChecked) return;
  state.draftChecked = true;
  if (!state.me || !['server', 'manager'].includes(state.me.role)) return;
  const draft = loadDraft();
  if (!draft || state.party) return;
  const choice = await openDialog({
    title: t('draft_found'),
    bodyHtml: `<p>${esc(t('draft_body'))}</p><p class="muted">${esc(draft.party.meal_period || '')} · ${draft.cart.length} item(s) · ${esc(fmtDateTime(draft.saved_at))}</p>`,
    actions: [{ id: 'resume', label: t('resume'), cls: 'primary' }, { id: 'discard', label: t('discard'), cls: '' }],
  });
  if (choice !== 'resume') { clearDraft(); return; }
  const fresh = await api(`/parties/${draft.party.id}`).catch(() => null);
  if (!fresh || fresh.status !== 'open') { clearDraft(); return; }
  state.party = fresh;
  state.cart = draft.cart;
  state.seats = fresh.seats.map((s) => ({
    resident_id: s.resident_id, guest_label: s.guest_label,
    label: s.resident ? `${s.resident.first_name} ${s.resident.last_name}` : `${s.guest_label} (Guest)`,
  }));
  renderSeats();
  document.querySelector('[data-tab="party"]').click();
  await presentOrderCard();
  if (draft.orderType) $('order-type').value = draft.orderType;
  $('order-card').scrollIntoView({ behavior: 'smooth' });
}
// Phase 1 (RD-134): the owner-protection prompt. Shown only to the
// owner account, only while it has no email or 2FA off — the two
// facts /me now reports. It surfaces the Wave 15 machinery (My
// Account email + 2FA enrollment); it builds nothing new.
function renderOwnerGuard() {
  const box = $('owner-guard');
  if (!box) return;
  const me = state.me;
  const missing = [];
  if (me && me.is_owner) {
    if (!me.email) missing.push(t('owner_missing_email'));
    if (!me.totp_enabled) missing.push(t('owner_missing_2fa'));
  }
  if (!missing.length || state.ownerGuardDismissed) { box.hidden = true; box.innerHTML = ''; return; }
  box.innerHTML = `<div class="og-card"><h2>⚠ ${esc(t('owner_guard_title'))}</h2>
    <p>${esc(t('owner_guard_body'))}</p>
    <ul>${missing.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>
    <div class="row">
      ${!me.email ? `<button class="btn primary" id="og-email">${esc(t('owner_add_email'))}</button>` : ''}
      ${!me.totp_enabled ? `<button class="btn primary" id="og-2fa">${esc(t('owner_setup_2fa'))}</button>` : ''}
      <button class="btn" id="og-dismiss">${esc(t('owner_dismiss'))}</button>
    </div></div>`;
  box.hidden = false;
  const goAccount = () => $('account-btn').click();
  const emailBtn = $('og-email'); if (emailBtn) emailBtn.addEventListener('click', goAccount);
  const tfaBtn = $('og-2fa'); if (tfaBtn) tfaBtn.addEventListener('click', goAccount);
  $('og-dismiss').addEventListener('click', () => { state.ownerGuardDismissed = true; box.hidden = true; });
}
document.querySelectorAll('#view-switcher .vs-btn').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
function afterSignIn() {
  // Wave 11: the first screens do not wait for settings. Show the
  // app as soon as sign-in lands; settings (demo banner, feature
  // switches) fetch alongside and apply when they arrive.
  showApp();
  api('/settings').then((s) => {
    state.settings = s;
    if (s.demo_data) $('demo-banner').hidden = false;
    applyFeatures();
  }).catch(() => { /* feature defaults stay on; settings retry on next load */ });
  // Phase 1 (RD-134): the sign-in response carries no email / 2FA
  // facts; refresh /me so the owner-protection prompt can decide.
  api('/me').then((m) => { state.me = { ...state.me, ...m }; renderOwnerGuard(); }).catch(() => {});
}
$('login-btn').addEventListener('click', async () => {
  const btn = $('login-btn');
  $('login-error').textContent = '';
  setBusy(btn, true, state.lang === 'es' ? 'Iniciando sesión…' : 'Signing in…');
  try {
    const res = await api('/login', { method: 'POST', body: { login_name: $('login-name').value.trim(), password: $('login-pass').value } });
    // Wave 15: with two-factor sign-in on, a correct password is
    // only half the sign-in. The API answers with a challenge
    // instead of a session; the code step below completes it.
    if (res && res.two_factor_required) {
      state.challengeToken = res.challenge_token;
      $('login-box').hidden = true;
      $('totp-box').hidden = false;
      $('totp-code').value = '';
      $('totp-error').textContent = '';
      $('totp-code').focus();
      return;
    }
    state.me = res;
    afterSignIn();
  } catch (e) { $('login-error').textContent = e.message; }
  finally { setBusy(btn, false); }
});
$('totp-btn').addEventListener('click', async () => {
  const btn = $('totp-btn');
  $('totp-error').textContent = '';
  setBusy(btn, true, 'Verifying…');
  try {
    state.me = await api('/login/totp', { method: 'POST', body: { challenge_token: state.challengeToken, code: $('totp-code').value.trim() } });
    state.challengeToken = null;
    $('totp-box').hidden = true;
    $('login-box').hidden = false;
    afterSignIn();
  } catch (e) { $('totp-error').textContent = e.message; }
  finally { setBusy(btn, false); }
});
$('totp-back-btn').addEventListener('click', () => {
  state.challengeToken = null;
  $('totp-box').hidden = true;
  $('login-box').hidden = false;
});
$('account-btn').addEventListener('click', () => {
  for (const v of ['view-server', 'view-kitchen', 'view-manager', 'view-self']) $(v).hidden = true;
  $('view-account').hidden = false;
  loadMyAccount();
});
// Phase 1 (RD-139): My Account gets its way back — to the view the
// user came from.
$('account-back').addEventListener('click', () => {
  $('view-account').hidden = true;
  showView(state.activeView || defaultViewFor(state.me.role));
});
$('signout').addEventListener('click', async () => {
  // Phase 4: a family session signs out through the family route —
  // the two session types never share a logout path.
  if (state.fam) { await api('/family/logout', { method: 'POST' }).catch(() => {}); }
  else { await api('/logout', { method: 'POST' }); }
  location.reload();
});
$('pending-btn').addEventListener('click', () => openPendingPanel());

// First-run setup: on a fresh deployment there are no staff accounts, so
// nobody can sign in. Ask the API whether setup is complete; if not, show
// the one-time "create the first manager" form instead of the sign-in form.
async function checkSetup() {
  try {
    const s = await api('/setup/state');
    const needed = !s.setup_complete;
    $('setup-box').hidden = !needed;
    $('login-box').hidden = needed;
    return needed;
  } catch { $('setup-box').hidden = true; $('login-box').hidden = false; return false; }
}
$('setup-btn').addEventListener('click', async () => {
  $('setup-error').textContent = '';
  const pw = $('setup-pass').value;
  if (pw !== $('setup-pass2').value) {
    $('setup-error').textContent = 'The two passwords do not match. Type the same password in both boxes.';
    return;
  }
  try {
    await api('/setup', { method: 'POST', body: { full_name: $('setup-name').value.trim(), login_name: $('setup-login').value.trim(), email: $('setup-email').value.trim(), password: pw } });
    $('setup-box').hidden = true;
    $('login-box').hidden = false;
    $('login-name').value = $('setup-login').value.trim();
    const note = $('login-note');
    note.hidden = false;
    note.textContent = 'Your manager account is created. Sign in with the login name and password you just chose.';
    $('login-pass').focus();
  } catch (e) { $('setup-error').textContent = e.message; }
});

// Forgot password (Wave 10): two steps against the public reset routes.
// The API always answers the request step generically, so this screen
// shows the same note whether or not a code was actually sent — it
// never reveals whether a login name or email exists.
// Wave 15: the reset flow shows which step you are on, and the
// code step offers a resend with a one-minute countdown (the API
// rate-limits requests anyway; the countdown keeps the screen
// honest about the wait instead of letting taps pile up).
function resetToStep(n) {
  $('reset-step1').hidden = n !== 1;
  $('reset-step2').hidden = n !== 2;
  document.querySelectorAll('#reset-steps li').forEach((li) => li.classList.toggle('on', Number(li.dataset.rstep) === n));
}
function startResendCountdown() {
  const btn = $('reset-resend-btn');
  const note = $('reset-resend-note');
  if (state.resetTimer) clearInterval(state.resetTimer);
  let left = 60;
  btn.disabled = true;
  note.textContent = `You can send a new code in ${left}s.`;
  state.resetTimer = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(state.resetTimer);
      state.resetTimer = null;
      btn.disabled = false;
      note.textContent = '';
    } else {
      note.textContent = `You can send a new code in ${left}s.`;
    }
  }, 1000);
}
$('forgot-btn').addEventListener('click', () => {
  $('login-box').hidden = true;
  $('reset-box').hidden = false;
  resetToStep(1);
  // Wave 16: sign-in accepts an email as the identifier, but the
  // recovery view works by login name — prefill only a login name,
  // never an email, so the code request is aimed at the right field.
  const ident = $('login-name').value.trim();
  $('reset-login').value = ident.includes('@') ? '' : ident;
  $('reset-login').focus();
});
$('reset-back-btn').addEventListener('click', () => {
  if (state.resetTimer) { clearInterval(state.resetTimer); state.resetTimer = null; }
  $('reset-box').hidden = true;
  $('login-box').hidden = false;
});
$('reset-send-btn').addEventListener('click', async () => {
  try {
    const res = await api('/password-reset/request', { method: 'POST', body: { login_name: $('reset-login').value.trim() } });
    const note = $('reset-note1');
    note.hidden = false;
    note.textContent = res.message || 'If an account matches, a code has been sent.';
    resetToStep(2);
    $('reset-error').textContent = '';
    startResendCountdown();
    $('reset-code').focus();
  } catch (e) {
    const note = $('reset-note1');
    note.hidden = false;
    note.textContent = e.message;
  }
});
$('reset-resend-btn').addEventListener('click', async () => {
  try {
    const res = await api('/password-reset/request', { method: 'POST', body: { login_name: $('reset-login').value.trim() } });
    $('reset-resend-note').textContent = res.message || 'A new code is on its way — the old one no longer works.';
    $('reset-error').textContent = '';
    startResendCountdown();
  } catch (e) { $('reset-error').textContent = e.message; }
});
$('reset-confirm-btn').addEventListener('click', async () => {
  $('reset-error').textContent = '';
  const pw = $('reset-pass').value;
  if (pw !== $('reset-pass2').value) {
    $('reset-error').textContent = 'The two passwords do not match. Type the same password in both boxes.';
    return;
  }
  try {
    const res = await api('/password-reset/confirm', { method: 'POST', body: { login_name: $('reset-login').value.trim(), code: $('reset-code').value.trim(), new_password: pw } });
    if (state.resetTimer) { clearInterval(state.resetTimer); state.resetTimer = null; }
    $('reset-box').hidden = true;
    $('login-box').hidden = false;
    $('login-name').value = $('reset-login').value.trim();
    const note = $('login-note');
    note.hidden = false;
    note.textContent = res.message || 'Your password has been reset. Sign in with the new password.';
    $('login-pass').focus();
  } catch (e) { $('reset-error').textContent = e.message; }
});

// ---------------- My account (Wave 15) ----------------
async function loadMyAccount() {
  try {
    const a = await api('/my-account');
    state.account = a;
    $('account-profile').textContent = `${a.full_name} · login ${a.login_name} · ${a.role}${a.is_owner ? ' · Owner account (protected)' : ''}`;
    $('account-email').value = a.email || '';
    // The owner account's password change needs a second factor;
    // the API says which one applies (authenticator, emailed code,
    // or none-ready, in which case the button stays disabled and
    // the warning box explains what to do first).
    $('account-factor-totp').hidden = !(a.is_owner && a.owner_second_factor === 'totp');
    $('account-factor-email').hidden = !(a.is_owner && a.owner_second_factor === 'email');
    $('account-factor-none').hidden = !(a.is_owner && a.owner_second_factor === 'none');
    $('account-pw-btn').disabled = Boolean(a.is_owner && a.owner_second_factor === 'none');
    const scOff = !a.security_center_enabled;
    $('account-totp-state').textContent = scOff
      ? 'The security center is turned off for this facility (Features & Plugins), so two-factor sign-in cannot be set up or used right now.'
      : (a.totp_enabled ? '' : 'Two-factor sign-in is off for your account.');
    $('account-totp-off-box').hidden = scOff || a.totp_enabled || state.enrolling;
    $('account-totp-enroll-box').hidden = !state.enrolling;
    $('account-totp-on-box').hidden = !a.totp_enabled;
    $('account-totp-codes-left').textContent = a.totp_enabled ? `${a.recovery_codes_remaining} recovery code${a.recovery_codes_remaining === 1 ? '' : 's'} left unused.` : '';
    $('account-sessions').innerHTML = a.sessions.length
      ? a.sessions.map((s) => `<div class="result-row"><div>${s.current ? '<strong>This session (this device)</strong>' : 'Another session'}<br><span class="muted">Signed in ${esc(fmtDateTime(s.created_at))} · runs until ${esc(fmtDateTime(s.expires_at))}</span></div></div>`).join('')
      : '<p class="muted">No sessions on file.</p>';
  } catch (e) { $('account-profile').textContent = e.message; }
}
$('account-email-btn').addEventListener('click', async () => {
  const msg = $('account-email-msg');
  try {
    const r = await api('/my-account/email', { method: 'POST', body: { email: $('account-email').value.trim() } });
    if (state.me) state.me.email = r.email;
    renderOwnerGuard();
    msg.textContent = r.email ? 'Email saved. Password reset codes will go to this address.' : 'Email cleared. Password reset by email is now unavailable for your account.';
  } catch (e) { msg.textContent = e.message; }
});
$('account-send-code-btn').addEventListener('click', async () => {
  const note = $('account-code-note');
  try {
    const r = await api('/my-account/password/code-request', { method: 'POST' });
    note.textContent = r.message || '';
    if (r.sent) {
      const btn = $('account-send-code-btn');
      btn.disabled = true;
      let left = 60;
      if (state.codeTimer) clearInterval(state.codeTimer);
      state.codeTimer = setInterval(() => {
        left -= 1;
        if (left <= 0) { clearInterval(state.codeTimer); state.codeTimer = null; btn.disabled = false; }
      }, 1000);
    }
  } catch (e) { note.textContent = e.message; }
});
$('account-pw-btn').addEventListener('click', async () => {
  const msg = $('account-pw-msg');
  const a = state.account || {};
  const body = { current_password: $('account-pw-current').value, new_password: $('account-pw-new').value };
  if (a.is_owner && a.owner_second_factor === 'totp') body.second_factor = $('account-code-totp').value.trim();
  if (a.is_owner && a.owner_second_factor === 'email') body.second_factor = $('account-code-email').value.trim();
  try {
    await api('/my-account/password', { method: 'POST', body });
    $('account-pw-current').value = '';
    $('account-pw-new').value = '';
    msg.textContent = 'Password changed. Your other sessions were signed out; this one stays signed in.';
  } catch (e) { msg.textContent = e.message; }
});
$('account-totp-enroll-btn').addEventListener('click', async () => {
  try {
    const r = await api('/my-account/totp/enroll', { method: 'POST' });
    state.enrolling = true;
    $('account-totp-secret').textContent = r.secret;
    $('account-totp-url').textContent = r.otpauth_url;
    $('account-totp-codes').textContent = r.recovery_codes.join('    ');
    $('account-totp-off-box').hidden = true;
    $('account-totp-enroll-box').hidden = false;
    $('account-totp-err').textContent = '';
  } catch (e) { $('account-totp-state').textContent = e.message; }
});
$('account-totp-activate-btn').addEventListener('click', async () => {
  try {
    await api('/my-account/totp/activate', { method: 'POST', body: { code: $('account-totp-code').value.trim() } });
    state.enrolling = false;
    $('account-totp-code').value = '';
    loadMyAccount();
  } catch (e) { $('account-totp-err').textContent = e.message; }
});
$('account-totp-disable-btn').addEventListener('click', async () => {
  try {
    await api('/my-account/totp/disable', { method: 'POST', body: { current_password: $('account-totp-disable-pass').value } });
    $('account-totp-disable-pass').value = '';
    $('account-totp-disable-err').textContent = '';
    loadMyAccount();
  } catch (e) { $('account-totp-disable-err').textContent = e.message; }
});
$('account-revoke-btn').addEventListener('click', async () => {
  const msg = $('account-sessions-msg');
  try {
    const r = await api('/my-account/sessions/revoke-others', { method: 'POST' });
    msg.textContent = r.revoked ? `Signed out ${r.revoked} other session${r.revoked === 1 ? '' : 's'}.` : 'There were no other sessions to sign out.';
    loadMyAccount();
  } catch (e) { msg.textContent = e.message; }
});

// Wave 15: show/hide toggles and the plain-language strength meter
// on the static password fields (sign-in, setup, reset, My Account).
// The meter is guidance only — the rule itself is the manager-set
// minimum length, and the server enforces it; the wording never
// promises more than length and variety can tell.
function passwordStrength(v) {
  const min = (state.settings && state.settings.password_min_length) || 8;
  if (!v) return null;
  if (v.length < min) return { label: `Too short — at least ${min} characters.`, pct: 15, cls: 'weak' };
  let score = 1;
  if (v.length >= min + 4) score += 1;
  if (/[a-z]/.test(v) && /[A-Z]/.test(v)) score += 1;
  if (/\d/.test(v)) score += 1;
  if (/[^A-Za-z0-9]/.test(v)) score += 1;
  if (score <= 2) return { label: 'Okay — it meets the rule. Longer is stronger.', pct: 45, cls: 'okay' };
  if (score === 3) return { label: 'Good password.', pct: 70, cls: 'good' };
  return { label: 'Strong password.', pct: 100, cls: 'strong' };
}
function bindPasswordTools() {
  document.querySelectorAll('[data-pw-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = $(btn.dataset.pwToggle);
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? t('pw_hide') : t('pw_show');
    });
  });
  document.querySelectorAll('[data-pw-meter]').forEach((box) => {
    const input = $(box.dataset.pwMeter);
    if (!input) return;
    input.addEventListener('input', () => {
      const s = passwordStrength(input.value);
      box.hidden = !s;
      if (!s) return;
      const fill = box.querySelector('.pw-meter-fill');
      fill.style.width = `${s.pct}%`;
      fill.className = `pw-meter-fill ${s.cls}`;
      box.querySelector('.pw-meter-text').textContent = s.label;
    });
  });
}
bindPasswordTools();

// ---------------- Tabs ----------------
document.querySelectorAll('#view-server .tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('#view-server .tab').forEach((x) => x.classList.toggle('active', x === t));
  for (const name of ['home', 'party', 'lookup', 'preorders', 'handover']) $(`tab-${name}`).hidden = name !== t.dataset.tab;
  if (t.dataset.tab === 'preorders') loadPreorderList();
  if (t.dataset.tab === 'handover') loadHandover();
}));
document.querySelectorAll('#view-manager .tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('#view-manager .tab').forEach((x) => x.classList.toggle('active', x === t));
  for (const name of ['home', 'residents', 'menu', 'cycles', 'staff', 'plans', 'preorders', 'reports', 'features', 'settings', 'family']) $(`mtab-${name}`).hidden = name !== t.dataset.mtab;
  if (t.dataset.mtab === 'home') loadManagerHome();
  if (t.dataset.mtab === 'family') loadManagerFamily();
  if (t.dataset.mtab === 'residents') loadManagerResidents();
  if (t.dataset.mtab === 'menu') loadManagerMenu();
  if (t.dataset.mtab === 'cycles') loadCycles();
  if (t.dataset.mtab === 'staff') loadManagerStaff();
  if (t.dataset.mtab === 'plans') loadPlans();
  if (t.dataset.mtab === 'preorders') loadManagerPreorders();
  if (t.dataset.mtab === 'reports') loadReports();
  if (t.dataset.mtab === 'features') loadFeatures();
  if (t.dataset.mtab === 'settings') loadSettingsTab();
}));
$('lang-toggle').addEventListener('click', () => {
  state.lang = state.lang === 'en' ? 'es' : 'en';
  storeSet('rd-lang', state.lang);
  applyLang();
  renderOwnerGuard();
});
$('text-toggle').addEventListener('click', () => {
  state.largeText = !state.largeText;
  storeSet('rd-large-text', state.largeText ? '1' : '0');
  applyLargeText();
});

// ---------------- Server: home ----------------
async function loadServerHome() {
  // Wave 11: the kitchen-load line and my-orders list are independent
  // — fetch them in parallel and render each as soon as its own data
  // lands, instead of chaining them one after another.
  const loadP = api('/kitchen/load').then((load) => {
    $('load-box').textContent = `Open tickets: ${load.open_tickets} (sent ${load.by_status.sent}, preparing ${load.by_status.preparing}, ready ${load.by_status.ready})` +
      (load.avg_prep_minutes_today != null ? ` · Average prep today: ${load.avg_prep_minutes_today} min` : ' · No completed tickets yet today.');
  }).catch(() => { $('load-box').textContent = 'Kitchen load unavailable.'; });
  const orders = await api('/orders?scope=mine').catch(() => []);
  state.myOrders = orders;
  $('my-orders').innerHTML = orders.length ? orders.slice().reverse().map(orderCard).join('') : ResiView.emptyState('🧾', 'No orders yet today', 'Tap a free table on the floor above — or start from the New table tab — and the orders you send will appear here with their live status.', '');
  bindOrderCardActions($('my-orders'));
  loadFloor();
  loadHomeDayStrips();
  await loadP;
}
// Phase 4 (RD-174/RD-176): the day's reservations and events ride
// the server home, under the floor — the two lists a server checks
// before seating anyone. Both default to facility-local today on
// the server; the client just renders what it is given.
async function loadHomeDayStrips() {
  const resBox = $('home-reservations');
  if (resBox) {
    const data = await api('/reservations').catch(() => ({ reservations: [] }));
    const rows = (data.reservations || []).filter((x) => x.status === 'booked');
    resBox.innerHTML = rows.length ? rows.map((x) => `<div class="result-row"><div><strong>${esc(x.table_label || '')}</strong> · ${esc(x.meal_period)} · ${esc(x.resident_name || '')}<br><span class="muted">${x.party_size} · ${x.guest_count ? `${x.guest_count} ${esc(t('guests_word'))} · ` : ''}${esc(x.guest_name || '')}${x.note ? ` · ${esc(x.note)}` : ''}</span></div></div>`).join('')
      : `<p class="muted">${esc(t('res_none'))}</p>`;
  }
  const evBox = $('home-events');
  if (evBox) {
    const rows = await api('/events?days=0').catch(() => []);
    evBox.innerHTML = rows.length ? rows.map((e) => `<div class="result-row"><div><strong>${esc(e.title)}</strong><br><span class="muted">${e.meal_period ? esc(e.meal_period) : esc(t('fam_all_day'))}${e.venue ? ` · ${esc(e.venue)}` : ''}${e.note ? `<br>${esc(e.note)}` : ''}</span></div></div>`).join('')
      : `<p class="muted">${esc(t('ev_none'))}</p>`;
  }
}
// Phase 2 (RD-153): a manager resolves a ticket's diet-change flags
// with a typed reason (kept on the ticket record and the audit log).
async function resolveDietAlert(orderId) {
  const reason = await dlgPrompt({ title: t('diet_alert_banner'), label: t('resolve_reason_ph') });
  if (!reason || !reason.trim()) return;
  try {
    await api(`/orders/${orderId}/diet-alert/resolve`, { method: 'POST', body: { reason: reason.trim() } });
    toast(t('saved'));
    loadServerHome(); loadKitchen();
  } catch (e) { toast(e.message, 'error'); }
}
// Phase 3 (RD-159): the substitution dialog. Pick the replacement;
// the server re-checks it against the seat's dietary record before
// anything changes. A hard stop shows its reasons here and offers
// the manager override (credentials + typed reason) in place —
// the same contract as the send-time override.
async function openSubstituteDialog(order, item) {
  await ensureMenuAll();
  const options = (state.menuAll || []).filter((m) => m.id !== item.menu_item_id);
  await openDialog({
    title: `${t('sub_title')}: ${item.item_name}`,
    bodyHtml: `<label>${esc(t('choose_sub'))} <select id="sub-pick">${options.map((m) => `<option value="${m.id}">${esc(m.name)} (${esc(m.meal_period)})</option>`).join('')}</select></label>
      <div id="sub-blocked" hidden></div>
      <div id="sub-override" hidden>
        <label>Manager login <input id="sub-ov-login" autocomplete="username"></label>
        <label>Password <input id="sub-ov-pass" type="password" autocomplete="current-password"></label>
        <label>${esc(t('override_reason_label'))} <input id="sub-ov-reason"></label>
      </div>
      <p class="error" id="sub-error" role="alert"></p>`,
    actions: [{ id: 'cancel', label: t('cancel'), cls: '' }, { id: 'apply', label: t('substitute'), cls: 'primary' }],
    onAction: async (id, root) => {
      if (id !== 'apply') return true;
      const body = { new_menu_item_id: root.querySelector('#sub-pick').value };
      const ovBox = root.querySelector('#sub-override');
      if (!ovBox.hidden) {
        const reason = root.querySelector('#sub-ov-reason').value.trim();
        if (!reason) { root.querySelector('#sub-error').textContent = t('override_reason_required'); return false; }
        body.override = { login_name: root.querySelector('#sub-ov-login').value.trim(), password: root.querySelector('#sub-ov-pass').value, reason };
      }
      try {
        const res = await api(`/orders/${order.id}/items/${item.id}/substitute`, { method: 'POST', body });
        toast(t('sub_done'));
        if (res.cautions && res.cautions.length) toast(`${t('cautions_recorded')} ${res.cautions[0].item_name}`, 'info', 7000);
        loadServerHome();
        return true;
      } catch (e) {
        if (e.status === 422 && e.data && e.data.blocked) {
          const box = root.querySelector('#sub-blocked');
          box.hidden = false;
          box.innerHTML = `<p><strong>⛔ ${esc(t('blocked_heading'))}</strong><br>${e.data.blocked.map((b) => b.conflicts.map((c) => esc(c.detail)).join('<br>')).join('<br>')}</p>`;
          ovBox.hidden = false;
          root.querySelector('#sub-error').textContent = '';
          return false;
        }
        root.querySelector('#sub-error').textContent = e.message;
        return false;
      }
    },
  });
}
// Phase 2 (RD-154): kitchen confirms a ticket's allergy items.
async function confirmAllergyItems(orderId) {
  try {
    await api(`/orders/${orderId}/allergy-confirm`, { method: 'POST' });
    toast(t('saved'));
    loadKitchen();
  } catch (e) { toast(e.message, 'error'); }
}
function bindOrderCardActions(root) {
  if (!root) return;
  root.querySelectorAll('[data-sub]').forEach((b) => b.addEventListener('click', () => {
    const [orderId, itemId] = b.dataset.sub.split(':');
    const order = state.myOrders.find((o) => o.id === orderId) || state.kdsTickets.find((o) => o.id === orderId);
    const item = order && order.items.find((i) => i.id === itemId);
    if (order && item) openSubstituteDialog(order, item);
  }));
  root.querySelectorAll('[data-resolve-alert]').forEach((b) => b.addEventListener('click', () => resolveDietAlert(b.dataset.resolveAlert)));
  root.querySelectorAll('[data-serve]').forEach((b) => b.addEventListener('click', () => advanceStatus(b.dataset.serve, 'served')));
  root.querySelectorAll('[data-deliver]').forEach((b) => b.addEventListener('click', () => advanceStatus(b.dataset.deliver, b.dataset.to)));
  root.querySelectorAll('[data-checks]').forEach((b) => b.addEventListener('click', () => toggleChecks(b.dataset.checks)));
  root.querySelectorAll('[data-rate]').forEach((b) => b.addEventListener('click', async () => {
    const [orderId, rating] = b.dataset.rate.split(':');
    const input = root.querySelector(`[data-fb-comment="${orderId}"]`);
    try {
      await api(`/orders/${orderId}/feedback`, { method: 'POST', body: { rating: Number(rating), comment: input ? input.value : '' } });
      loadServerHome();
    } catch (e) { toast(e.message, 'error'); }
  }));
}

// ---------------- Dining-room floor view (Wave 8) ----------------
// The centerpiece of the server home: every table in the room as a
// live card — state color, seats, server, age — derived from the
// tables list plus the light floor feed (GET /orders?scope=floor).
// Tapping a free table starts a party on it; tapping an occupied one
// opens its order below the grid.
async function loadFloor() {
  const box = $('floor-box');
  if (!box) return;
  if (!box.querySelector('.floor-table')) box.innerHTML = skeletonRows(2);
  const [tables, orders] = await Promise.all([
    api('/tables').catch(() => []),
    api('/orders?scope=floor').catch(() => []),
  ]);
  state.floorStates = ResiView.floorStates(tables, orders, { myPartyTableId: state.party ? state.party.table_id : null });
  $('floor-legend').innerHTML = Object.entries(ResiView.FLOOR_STATES)
    .filter(([k]) => ['free', 'ordering', 'sent', 'preparing', 'ready', 'served'].includes(k))
    .map(([, m]) => `<span><span class="floor-dot" style="background:${m.color}"></span>${m.label}</span>`).join('')
    + `<span><span class="floor-dot" style="background:var(--warn)"></span>⚠ ${esc(t('needs_attention'))}</span>`;
  const canEditPlan = Boolean(state.me && state.me.role === 'manager');
  box.innerHTML = state.floorStates.length
    ? (state.floorView === 'list' ? ResiView.floorListHtml(state.floorStates, esc)
      : state.floorView === 'plan' ? ResiView.floorPlanHtml(state.floorStates, esc, { editable: canEditPlan, unplacedLabel: t('unplaced') })
      : ResiView.floorGridHtml(state.floorStates, esc))
    : ResiView.emptyState('🪑', 'No tables in the dining room yet', 'Tables are the floor plan servers work from. A manager adds them under Settings — then every table shows here with its live state.', '');
  box.querySelectorAll('[data-floor-table]').forEach((b) => b.addEventListener('click', () => floorTableTap(b.dataset.floorTable)));
  const hintEl = $('floor-plan-hint');
  if (hintEl && state.floorView !== 'plan') hintEl.hidden = true;
  if (state.floorView === 'plan') wireFloorPlan(box, canEditPlan);
}
// Phase 3 (RD-163): the drag-and-drop floor plan. Managers drag
// tables (pointer events — mouse and touch alike); the drop saves
// through the same manager-only, audited PATCH the Settings form
// uses. The keyboard path is a first-class citizen: a focused
// table moves with the arrow keys (Shift = bigger steps) and the
// move saves when the keys pause. Servers and the demo visitor
// get the identical plan with no drag handlers at all — read-only
// enforced here in the client and again on the server.
function wireFloorPlan(box, editable) {
  const hint = $('floor-plan-hint');
  if (hint) hint.hidden = !editable;
  box.querySelectorAll('[data-plan-table]').forEach((chip) => {
    const tableId = chip.dataset.planTable;
    if (!editable) return; // taps already bound via data-floor-table
    chip.addEventListener('click', () => {
      if (chip.dataset.suppressClick) { delete chip.dataset.suppressClick; return; }
      floorTableTap(tableId);
    });
    let drag = null;
    chip.addEventListener('pointerdown', (ev) => {
      if (ev.button !== undefined && ev.button !== 0) return;
      const plan = chip.classList.contains('in-tray')
        ? chip.closest('.fp-tray').previousElementSibling
        : chip.closest('.floor-plan');
      if (!plan || !plan.classList.contains('floor-plan')) return;
      drag = { plan, startX: ev.clientX, startY: ev.clientY, moved: false };
      chip.setPointerCapture(ev.pointerId);
    });
    chip.addEventListener('pointermove', (ev) => {
      if (!drag) return;
      const dx = ev.clientX - drag.startX; const dy = ev.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) < 6) return;
      if (!drag.moved) {
        drag.moved = true;
        chip.classList.remove('in-tray');
        chip.classList.add('dragging');
        drag.plan.appendChild(chip);
      }
      const rect = drag.plan.getBoundingClientRect();
      const x = Math.min(97, Math.max(3, ((ev.clientX - rect.left) / rect.width) * 100));
      const y = Math.min(95, Math.max(5, ((ev.clientY - rect.top) / rect.height) * 100));
      chip.style.left = `${x}%`; chip.style.top = `${y}%`;
      drag.x = Math.round(x); drag.y = Math.round(y);
    });
    chip.addEventListener('pointerup', async () => {
      if (!drag) return;
      const wasDrag = drag.moved; const { x, y } = drag;
      drag = null;
      chip.classList.remove('dragging');
      if (!wasDrag) return;
      chip.dataset.suppressClick = '1';
      try {
        await api(`/tables/${tableId}`, { method: 'PATCH', body: { pos_x: x, pos_y: y } });
        toast(t('table_saved'));
      } catch (e) { toast(e.message, 'error'); }
      loadFloor();
    });
    let nudgeTimer = null;
    chip.addEventListener('keydown', (ev) => {
      const step = ev.shiftKey ? 10 : 2;
      const deltas = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      const d = deltas[ev.key];
      if (!d) return;
      ev.preventDefault();
      const s = state.floorStates.find((x) => x.table.id === tableId);
      if (!s) return;
      const nx = Math.min(100, Math.max(0, (s.table.pos_x != null ? s.table.pos_x : 50) + d[0]));
      const ny = Math.min(100, Math.max(0, (s.table.pos_y != null ? s.table.pos_y : 50) + d[1]));
      s.table.pos_x = nx; s.table.pos_y = ny;
      if (!chip.classList.contains('in-tray')) { chip.style.left = `${nx}%`; chip.style.top = `${ny}%`; }
      clearTimeout(nudgeTimer);
      nudgeTimer = setTimeout(async () => {
        try { await api(`/tables/${tableId}`, { method: 'PATCH', body: { pos_x: nx, pos_y: ny } }); toast(t('table_saved')); }
        catch (e) { toast(e.message, 'error'); }
        loadFloor();
      }, 600);
    });
  });
}
function floorTableTap(tableId) {
  const s = state.floorStates.find((x) => x.table.id === tableId);
  if (!s) return;
  const detail = $('floor-detail');
  if (s.state === 'free' || s.state === 'ordering') {
    detail.innerHTML = '';
    const sel = $('party-table');
    if (sel) sel.value = tableId;
    document.querySelector('[data-tab="party"]').click();
    if (s.state === 'free') $('seat-search').focus();
    return;
  }
  const mine = state.myOrders.find((o) => o.id === s.order.id);
  if (mine) {
    detail.innerHTML = orderCard(mine);
    bindOrderCardActions(detail);
  } else {
    detail.innerHTML = `<div class="ticket rise"><strong>${esc(s.table.label)}</strong> · ${esc(s.order.meal_period || '')} · <span class="status">${esc(s.order.status)}</span> · <span class="age">${s.ageMin} min</span><br>` +
      `${s.order.seats} seat(s) · ${s.order.items_count} item(s) · Server ${esc(s.order.server_name || '')}. This table is being served by ${esc(s.order.server_name || 'another server')}.</div>`;
  }
  detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
$('floor-view-grid').addEventListener('click', () => { state.floorView = 'floor'; $('floor-view-grid').classList.add('active'); $('floor-view-list').classList.remove('active'); $('floor-view-plan').classList.remove('active'); loadFloor(); });
$('floor-view-list').addEventListener('click', () => { state.floorView = 'list'; $('floor-view-list').classList.add('active'); $('floor-view-grid').classList.remove('active'); $('floor-view-plan').classList.remove('active'); loadFloor(); });
$('floor-view-plan').addEventListener('click', () => { state.floorView = 'plan'; $('floor-view-plan').classList.add('active'); $('floor-view-grid').classList.remove('active'); $('floor-view-list').classList.remove('active'); loadFloor(); });
// Phase 3 (RD-162): LIVE UPDATES. One poller for the whole app: it
// fetches only the server's change digest (a hash + counts) every
// few seconds while the tab is visible, and refetches the visible
// view only when the digest actually changed. Hidden tabs poll
// nothing; returning to the tab polls at once. This replaces the
// old fixed floor (30s) and kitchen (15s) full-refetch timers.
let livePollerStarted = false;
function startLivePoller() {
  if (livePollerStarted) return;
  livePollerStarted = true;
  setInterval(pollLive, 6000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollLive(); });
  pollLive();
}
async function pollLive() {
  if (!state.me || document.hidden) return;
  try {
    const d = await api('/live/digest');
    state.online = true;
    if (state.liveDigest !== null && d.digest !== state.liveDigest) refreshVisibleViews();
    state.liveDigest = d.digest;
  } catch (e) {
    if (isNetworkError(e)) { state.online = false; renderPendingIndicator(); }
  }
}
function refreshVisibleViews() {
  if (!$('view-kitchen').hidden) { loadKitchen(); return; }
  if (!$('view-server').hidden && !$('tab-home').hidden) loadServerHome();
}
// Wave 9: one-tap meal ratings (1–5 as faces). Offered only on
// completed orders (served / delivered) — the API refuses feedback
// on anything else — and only while the feedback module is on.
const RATING_FACES = ['😞', '😕', '😐', '🙂', '😊'];
function feedbackHtml(o) {
  if (o.feedback) {
    return `<div class="fb-done">Meal rated ${'★'.repeat(o.feedback.rating)}${'☆'.repeat(5 - o.feedback.rating)}${o.feedback.comment ? ` — “${esc(o.feedback.comment)}”` : ''}</div>`;
  }
  if ((o.status === 'served' || o.status === 'delivered') && feat('resident_feedback')) {
    return `<div class="fb-row"><span class="fb-q">How was this meal?</span>` +
      RATING_FACES.map((f, i) => `<button class="fb-face" data-rate="${o.id}:${i + 1}" title="${i + 1} of 5" aria-label="Rate ${i + 1} of 5">${f}</button>`).join('') +
      `<input class="fb-comment" data-fb-comment="${o.id}" placeholder="Optional comment" aria-label="Optional comment"></div>`;
  }
  return '';
}
function orderCard(o) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(o.sent_at)) / 60000));
  // Phase 3 (RD-159): substitutions show on the card ("subbed:
  // X → Y") and, while the kitchen can still act on the ticket,
  // each line offers the Substitute action — the server enforces
  // ownership and re-checks safety on every call.
  const canSub = o.status === 'sent' || o.status === 'preparing';
  const items = o.items.map((i) => `Seat ${i.seat_number} (${esc(i.resident_name || i.guest_label || 'Guest')}): ${i.quantity}× ${esc(i.item_name)}${i.substituted_from_name ? ` <span class="sub-note">${esc(t('subbed'))}: ${esc(i.substituted_from_name)} → ${esc(i.item_name)}</span>` : ''}${i.course > 1 ? ` · course ${i.course}${i.course_status === 'held' ? ' (HELD)' : ''}` : ''}${i.modifiers ? ` — ${esc(i.modifiers)}` : ''}${i.special_instructions ? ` — “${esc(i.special_instructions)}”` : ''}${i.safety_level && i.safety_level !== 'green' ? ` ${levelChip(i.safety_level)}` : ''}${i.diet_alert === 'blocked' ? ` <strong class="diet-alert-flag">⛔ ${esc(t('diet_alert_banner'))}</strong>` : ''}${canSub ? ` <button class="btn small" data-sub="${o.id}:${i.id}">${esc(t('substitute'))}</button>` : ''}`).join('<br>');
  let actions = '';
  if (o.status === 'ready' && o.order_type !== 'in_room') actions = `<button class="btn primary small" data-serve="${o.id}">Mark served</button> `;
  if (o.status === 'ready' && o.order_type === 'in_room') actions = `<button class="btn primary small" data-deliver="${o.id}" data-to="out_for_delivery">Out for delivery</button> `;
  if (o.status === 'out_for_delivery') actions = `<button class="btn primary small" data-deliver="${o.id}" data-to="delivered">Mark delivered</button> `;
  // Phase 2 (RD-153): the diet-change alert rides on the server's
  // card too, with the manager's resolve action.
  const alertHtml = o.diet_alert ? `<div class="diet-alert-banner" role="alert">⛔ ${esc(t('diet_alert_banner'))}${state.me && state.me.role === 'manager' ? ` <button class="btn small danger" data-resolve-alert="${o.id}">${esc(t('resolve_flag'))}</button>` : ''}</div>` : '';
  return `<div class="ticket ${o.age_band}"><strong>${esc(o.table_label || 'Table')}</strong> · ${esc(o.meal_period || '')}${o.order_type === 'in_room' ? ' · <span class="badge">In-room tray</span>' : ''} · <span class="status">${esc(o.status)}</span> · <span class="age">${mins} min</span>${alertHtml}<br>${items}<br>${actions}` +
    `<button class="btn small" data-checks="${o.id}">Split checks</button><div id="checks-${o.id}"></div>${feedbackHtml(o)}</div>`;
}
async function toggleChecks(orderId) {
  const box = $(`checks-${orderId}`);
  if (!box) return;
  if (box.innerHTML) { box.innerHTML = ''; return; }
  try {
    const data = await api(`/orders/${orderId}/checks`);
    box.innerHTML = data.checks.map((c) => `<div class="seat-chip"><span>${esc(c.label)} (${c.kind}) — ${money(c.total_cents)} · ${esc(c.status)}${c.payment ? ` · ${esc(c.payment.method)}` : ''}</span>` +
      (c.status !== 'settled' ? `<span><select id="pay-${orderId}-${CSS.escape(c.check_key)}"><option value="plan">Meal plan</option><option value="card">Card</option><option value="cash">Cash</option><option value="room_charge">Room charge</option></select> <button class="btn small" data-settle="${orderId}" data-key="${esc(c.check_key)}">Settle</button></span>` : '') + '</div>').join('');
    box.querySelectorAll('[data-settle]').forEach((b) => b.addEventListener('click', async () => {
      const sel = document.getElementById(`pay-${orderId}-${CSS.escape(b.dataset.key)}`);
      try {
        await api(`/orders/${orderId}/checks/settle`, { method: 'POST', body: { check_key: b.dataset.key, method: sel ? sel.value : 'card' } });
        box.innerHTML = ''; toggleChecks(orderId);
      } catch (e) { toast(e.message, 'error'); }
    }));
  } catch (e) { box.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}
async function advanceStatus(orderId, to) {
  try { await api(`/orders/${orderId}/status`, { method: 'POST', body: { to } }); loadServerHome(); loadKitchen(); }
  catch (e) { toast(e.message, 'error'); }
}

// ---------------- Server: lookup ----------------
let lookupTimer;
$('lookup-q').addEventListener('input', () => {
  clearTimeout(lookupTimer);
  lookupTimer = setTimeout(async () => {
    const q = $('lookup-q').value.trim();
    const rows = await api(`/residents?q=${encodeURIComponent(q)}`).catch(() => []);
    await ensureMenuAll();
    $('lookup-results').innerHTML = rows.length ? rows.map((r) =>
      residentCard(r, `<button class="btn small primary" data-start-table="${r.id}" data-name="${esc(r.first_name)} ${esc(r.last_name)}">Start a table</button><button class="btn small" data-profile="${r.id}">${esc(t('profile'))}</button>`)).join('')
      : ResiView.emptyState('🔎', 'No residents match that search', 'Try a first name, a last name, or an apartment number. If the person is new, a manager adds them under Residents first.', '');
    bindProfileButtons();
    document.querySelectorAll('[data-start-table]').forEach((b) => b.addEventListener('click', () => {
      if (!state.seats.some((s) => s.resident_id === b.dataset.startTable)) {
        state.seats.push({ resident_id: b.dataset.startTable, label: b.dataset.name });
      }
      renderSeats();
      document.querySelector('[data-tab="party"]').click();
    }));
  }, 200);
});

// ---------------- Server: party builder ----------------
async function loadTables() {
  const tables = await api('/tables').catch(() => []);
  $('party-table').innerHTML = tables.map((t) => `<option value="${t.id}">${esc(t.label)}</option>`).join('');
}
let seatSearchTimer;
$('seat-search').addEventListener('input', () => {
  clearTimeout(seatSearchTimer);
  seatSearchTimer = setTimeout(async () => {
    const q = $('seat-search').value.trim();
    if (!q) { $('seat-results').innerHTML = ''; return; }
    const rows = await api(`/residents?q=${encodeURIComponent(q)}`).catch(() => []);
    await ensureMenuAll();
    $('seat-results').innerHTML = rows.map((r) =>
      residentCard(r, `<button class="btn small primary" data-add-seat="${r.id}" data-name="${esc(r.first_name)} ${esc(r.last_name)}">Add seat</button><button class="btn small" data-profile="${r.id}">${esc(t('profile'))}</button>`)).join('');
    bindProfileButtons();
    document.querySelectorAll('[data-add-seat]').forEach((b) => b.addEventListener('click', () => {
      state.seats.push({ resident_id: b.dataset.addSeat, label: b.dataset.name });
      renderSeats();
    }));
  }, 200);
});
$('seat-add-guest').addEventListener('click', async () => {
  const name = await dlgPrompt({ title: t('guest_seat'), label: t('guest_name_label') });
  if (!name || !name.trim()) return;
  state.seats.push({ resident_id: null, guest_label: name.trim(), label: `${name.trim()} (Guest)` });
  renderSeats();
});
$('seat-add').addEventListener('click', () => { $('seat-search').focus(); });
// Quick-start sizes set the target for this table; seats are then added
// one by one with no cap — a party table (5+) simply keeps growing.
let targetSeats = 0;
document.querySelectorAll('[data-quick-start]').forEach((b) => b.addEventListener('click', () => {
  targetSeats = Number(b.dataset.quickStart);
  renderSeats();
  $('seat-search').focus();
}));
function partyKindLabel(count) {
  if (count === 0) return 'No seats yet. A party table starts at five seats and grows as far as you keep adding.';
  if (count === 1) return 'Table of one · 1 seat';
  if (count < 5) return `Table of ${['', '', 'two', 'three', 'four'][count]} · ${count} seats`;
  return `Party table · ${count} seats — no limit, keep adding`;
}
function renderSeats() {
  const kind = partyKindLabel(state.seats.length);
  $('party-kind').textContent = targetSeats && state.seats.length < targetSeats
    ? `${kind} · building toward ${targetSeats} seats — add ${targetSeats - state.seats.length} more, or keep going past it`
    : kind;
  $('seat-list').innerHTML = state.seats.map((s, i) =>
    `<div class="seat-chip"><span>Seat ${i + 1}: ${esc(s.label)}${s.resident_id ? '' : ' <span class="badge guest">Guest</span>'}</span><button class="btn small" data-remove-seat="${i}">Remove</button></div>`).join('');
  document.querySelectorAll('[data-remove-seat]').forEach((b) => b.addEventListener('click', () => { state.seats.splice(Number(b.dataset.removeSeat), 1); renderSeats(); }));
}
$('party-create').addEventListener('click', async () => {
  $('party-error').textContent = '';
  if (!state.seats.length) { $('party-error').textContent = 'Add at least one seat first.'; return; }
  try {
    const party = await api('/parties', { method: 'POST', body: {
      table_id: $('party-table').value, meal_period: $('party-period').value,
      seats: state.seats.map((s, i) => ({ seat_number: i + 1, resident_id: s.resident_id, guest_label: s.guest_label || null })),
    } });
    state.party = await api(`/parties/${party.id}`);
    state.cart = [];
    await presentOrderCard();
    $('order-card').scrollIntoView({ behavior: 'smooth' });
  } catch (e) { $('party-error').textContent = e.message; }
});
// Phase 3 (RD-166): the order-card presentation, shared by a fresh
// party and a restored on-device draft — same seats, same dietary
// banner, same menu, either way.
async function presentOrderCard() {
    $('order-card').hidden = false;
    $('order-title').textContent = `${state.party.meal_period} · ${state.party.seats.length} seat(s)`;
    const flags = state.party.seats.filter((s) => s.resident).map((s) => {
      const r = s.resident; const d = r.dietary || {};
      const bits = [];
      if (d.allergies && d.allergies.length) bits.push(`allergies: ${d.allergies.join(', ')}`);
      if (d.diet_type && d.diet_type !== 'regular') bits.push(d.diet_type);
      if (d.texture && d.texture !== 'regular') bits.push(`${d.texture} texture`);
      if (d.alcohol_allowed === false) bits.push('no alcohol');
      return bits.length ? `Seat ${s.seat_number} — ${r.first_name} ${r.last_name}: ${bits.join(' · ')}` : null;
    }).filter(Boolean);
    const dsum = $('dietary-summary');
    dsum.textContent = flags.length ? `⚠ Dietary flags at this table — check every order against these:\n${flags.join('\n')}` : '✓ No dietary flags at this table.';
    dsum.className = `dietary-banner ${flags.length ? 'has-flags' : 'clear'}`;
    $('order-seat').innerHTML = state.party.seats.map((s) =>
      `<option value="${s.id}">Seat ${s.seat_number} — ${esc(s.resident ? `${s.resident.first_name} ${s.resident.last_name}` : `${s.guest_label} (Guest)`)}${s.resident && s.resident.plan ? ` · plan balance ${esc(s.resident.plan.balance_display)}` : ''}</option>`).join('');
    buildCatRail();
    await loadMenuGrid();
    renderReview();
    renderSeatRail();
}

// ---------------- Server: order entry ----------------
async function loadMenuGrid() {
  const period = state.party.meal_period;
  state.menu = await api(`/menu?meal_period=${encodeURIComponent(period)}`).catch(() => []);
  renderMenuGrid();
}
const CATEGORIES = ['', 'entrée', 'starter', 'side', 'beverage', 'alcohol', 'dessert'];
function buildCatRail() {
  const rail = $('cat-rail');
  if (!rail) return;
  rail.innerHTML = CATEGORIES.map((c) =>
    `<button class="cat-btn ${($('order-category').value || '') === c ? 'active' : ''}" data-cat="${esc(c)}">${c ? miArt(c) : '<span class="mi-art cat-default"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg></span>'}<span>${c ? esc(c) : 'All'}</span></button>`).join('');
  rail.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => {
    $('order-category').value = b.dataset.cat;
    rail.querySelectorAll('.cat-btn').forEach((x) => x.classList.toggle('active', x === b));
    renderMenuGrid();
  }));
}
function renderMenuGrid() {
  const cat = $('order-category').value;
  const items = state.menu.filter((i) => !cat || i.category === cat);
  $('menu-grid').innerHTML = items.length ? items.map((i) => menuItemCard(i, `data-item="${i.id}"`)).join('')
    : '<p class="muted">No items in this category for this meal.</p>';
  document.querySelectorAll('[data-item]').forEach((b) => b.addEventListener('click', () => {
    const item = state.menu.find((m) => m.id === b.dataset.item);
    state.cart.push({ seat_id: $('order-seat').value, menu_item_id: item.id, item_name: item.name, quantity: 1, modifiers: '', special_instructions: '', course: Number($('order-course').value) || 1 });
    renderReview();
    renderSeatRail();
  }));
}
$('order-category').addEventListener('change', renderMenuGrid);
// Wave 8: per-seat rail — tap a seat to order for them; the count badge
// is that seat's running item count, and a red ⚠ marks a seat whose
// resident has dietary flags the server must keep in view.
function renderSeatRail() {
  const rail = $('seat-rail');
  if (!rail || !state.party) return;
  const activeId = $('order-seat').value;
  rail.innerHTML = state.party.seats.map((s) => {
    const count = state.cart.filter((c) => c.seat_id === s.id).reduce((a, c) => a + (c.quantity || 1), 0);
    const name = s.resident ? `${s.resident.first_name} ${s.resident.last_name}` : `${s.guest_label} (Guest)`;
    const d = s.resident && s.resident.dietary;
    const warn = d && ((d.allergies && d.allergies.length) || (d.diet_type && d.diet_type !== 'regular') || (d.texture && d.texture !== 'regular') || d.alcohol_allowed === false);
    // Phase 2 (RD-149): a resident seat with no dietary record — or
    // one never reviewed — is labeled "Not reviewed" right on the
    // rail, never left looking safe.
    const notReviewed = s.resident_id && (!d || !d.reviewed_at);
    return `<button class="seat-btn ${s.id === activeId ? 'active' : ''}" data-seat-pick="${s.id}"><span class="sb-name">Seat ${s.seat_number} — ${esc(name)}${warn ? ' <span class="sb-warn" title="Dietary flags on file">⚠</span>' : ''}${notReviewed ? ` <span class="badge caution">${esc(t('not_reviewed'))}</span>` : ''}</span><span class="sb-count">${count}</span></button>`;
  }).join('');
  rail.querySelectorAll('[data-seat-pick]').forEach((b) => b.addEventListener('click', () => {
    $('order-seat').value = b.dataset.seatPick;
    renderSeatRail();
  }));
}
// Wave 8: live dietary warning banner. Mirrors the server rules so a
// conflict is unmissable *while the order is being built* — full-width,
// plain words, item by item. It never blocks or allows anything: the
// server-side hard stop at Send (with manager override) is unchanged.
// Phase 2 (RD-148/RD-155): the mirror is now the three-level
// assessment — reds (blocked) and yellows (cautions: allowed, and
// recorded on the order) are shown as separate, labeled groups so
// staff see the same levels the server will return.
function cartAssessments() {
  if (!state.party) return [];
  const out = [];
  for (const c of state.cart) {
    const seat = state.party.seats.find((s) => s.id === c.seat_id);
    const item = state.menu.find((m) => m.id === c.menu_item_id);
    if (!seat || !item) continue;
    const dietary = seat.resident_id ? (seat.resident && seat.resident.dietary) : null;
    const result = ResiView.assessItem(dietary, item, state.settings || {}, { mappings: state.iddsiMappings, guest: !seat.resident_id });
    if (result.level !== 'green') {
      out.push({ seat_id: c.seat_id, menu_item_id: c.menu_item_id, seat_number: seat.seat_number, who: seat.resident ? `${seat.resident.first_name} ${seat.resident.last_name}` : (seat.guest_label || 'Guest'), level: result.level, conflicts: result.conflicts });
    }
  }
  return out;
}
function renderConflictBanner() {
  const banner = $('conflict-banner');
  if (!banner) return;
  const assessed = cartAssessments();
  const reds = assessed.filter((a) => a.level === 'red');
  const yellows = assessed.filter((a) => a.level === 'yellow');
  if (!assessed.length) { banner.hidden = true; banner.innerHTML = ''; return; }
  banner.hidden = false;
  const lines = (list) => `<ul>` + list.map((b) => b.conflicts.map((c) => `<li>Seat ${b.seat_number} (${esc(b.who)}): ${esc(c.detail)}</li>`).join('')).join('') + `</ul>`;
  banner.innerHTML =
    (reds.length ? `<strong>⛔ ${esc(t('blocked_heading'))}</strong>${lines(reds)}<span>Sending will stop and ask for a manager — or remove the item now.</span>` : '')
    + (yellows.length ? `<strong>⚠ ${esc(t('cautions_heading'))}</strong>${lines(yellows)}` : '');
}
function renderReview() {
  const seatLabel = (id) => { const s = state.party.seats.find((x) => x.id === id); return s ? `Seat ${s.seat_number}` : 'Seat'; };
  const assessments = cartAssessments();
  $('order-review').innerHTML = state.cart.length ? state.cart.map((c, i) => {
    const item = state.menu.find((m) => m.id === c.menu_item_id);
    const price = item ? money((item.price_cents || 0) * (c.quantity || 1)) : '';
    // Phase 2 (RD-155): each review line carries its safety level.
    const a = assessments.find((x) => x.seat_id === c.seat_id && x.menu_item_id === c.menu_item_id);
    // Phase 3 (RD-164): the course is set per line here (the picker
    // by the menu sets the default at add time); a course above 1
    // rides the existing course-hold — the kitchen fires it later.
    return `<div class="ticket-line"><span class="tl-main"><span class="tl-seat">${seatLabel(c.seat_id)}</span> · ${esc(c.item_name)} ×${c.quantity} ${levelChip(a ? a.level : 'green')}<br><span class="muted">${price}</span> <label class="course-pick">Course <select data-course="${i}" aria-label="Course for ${esc(c.item_name)}">${[1, 2, 3].map((n) => `<option value="${n}" ${Number(c.course || 1) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>${c.course > 1 ? ' <span class="muted">(held)</span>' : ''}</span><span><button class="btn small" data-note="${i}">Note</button> <button class="btn small" data-del="${i}">Remove</button></span></div>`;
  }).join('')
    : '<p class="muted">Nothing added yet. Tap menu items to build the order.</p>';
  const totalCents = state.cart.reduce((a, c) => { const item = state.menu.find((m) => m.id === c.menu_item_id); return a + (item ? (item.price_cents || 0) * (c.quantity || 1) : 0); }, 0);
  $('ticket-total').innerHTML = state.cart.length ? `<div class="ticket-total"><span>Ticket total</span><span>${money(totalCents)}</span></div>` : '';
  renderConflictBanner();
  // Nutrition summary from facility-entered menu values only — and
  // only while the nutrition module is on (Features & Plugins).
  const totals = { calories: 0, sodium_mg: 0, sugar_g: 0, protein_g: 0 };
  let complete = state.cart.length > 0;
  for (const c of state.cart) {
    const item = state.menu.find((m) => m.id === c.menu_item_id);
    const n = (item && item.nutrition) || {};
    if (!Object.keys(n).length) complete = false;
    for (const k of Object.keys(totals)) totals[k] += (n[k] || 0) * (c.quantity || 1);
  }
  $('order-nutrition').textContent = state.cart.length && feat('nutrition_summaries')
    ? `Nutrition (facility-entered values): ${totals.calories} cal · sodium ${totals.sodium_mg} mg · sugar ${totals.sugar_g} g · protein ${totals.protein_g} g${complete ? '' : ' — some items have no values entered, so totals are partial.'}`
    : '';
  document.querySelectorAll('[data-course]').forEach((sel) => sel.addEventListener('change', () => {
    const c = state.cart[Number(sel.dataset.course)];
    if (c) { c.course = Number(sel.value) || 1; renderReview(); }
  }));
  document.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => { state.cart.splice(Number(b.dataset.del), 1); renderReview(); renderSeatRail(); }));
  document.querySelectorAll('[data-note]').forEach((b) => b.addEventListener('click', async () => {
    const c = state.cart[Number(b.dataset.note)];
    const note = await dlgPrompt({ title: t('special_instructions'), label: t('special_instructions'), value: c.special_instructions || '', placeholder: t('special_instructions_ph') });
    if (note !== null) { c.special_instructions = note; renderReview(); }
  }));
  // Phase 3 (RD-166): every cart change persists the draft on this
  // device, so a dropped connection or a restarted app never loses
  // an order being built. It is a draft — never a send.
  saveDraft();
}
function selectedSeatResidentId() {
  const seat = state.party.seats.find((s) => s.id === $('order-seat').value);
  return seat ? seat.resident_id : null;
}
// Phase 3 (RD-164): "the usual" and "repeat last order" add items
// through ONE checked path. Every candidate is looked up on today's
// menu and run through the same client safety mirror the order
// screen uses (cartAssessments' assessItem); anything that cannot
// be added is REPORTED with its reason in a dialog — never silently
// dropped, never silently added. The server re-checks everything
// again at send time, so a stale mirror can never push an unsafe
// dish through.
function addItemsWithReport(candidates, seat) {
  const added = [];
  const skipped = [];
  for (const cand of candidates) {
    const item = state.menu.find((m) => m.id === cand.menu_item_id);
    if (!item) { skipped.push({ name: cand.name, reason: t('reason_not_today') }); continue; }
    if (item.is_86d) { skipped.push({ name: cand.name, reason: t('reason_sold_out') }); continue; }
    if (!item.available) { skipped.push({ name: cand.name, reason: t('reason_not_today') }); continue; }
    const dietary = seat.resident_id ? (seat.resident && seat.resident.dietary) : null;
    const verdict = ResiView.assessItem(dietary, item, state.settings || {}, { mappings: state.iddsiMappings, guest: !seat.resident_id });
    if (verdict.level === 'red') {
      skipped.push({ name: cand.name, reason: verdict.conflicts.map((c) => c.detail).join(' ') });
      continue;
    }
    state.cart.push({ seat_id: seat.id, menu_item_id: item.id, item_name: item.name, quantity: cand.quantity || 1, modifiers: cand.modifiers || '', special_instructions: cand.special_instructions || '', course: cand.course || 1 });
    added.push(cand.name);
  }
  if (added.length) { renderReview(); renderSeatRail(); }
  return { added, skipped };
}
async function showAddReport(titleKey, result) {
  const parts = [];
  if (result.added.length) parts.push(`<p><strong>✓ ${esc(t('items_added'))}</strong><br>${result.added.map(esc).join('<br>')}</p>`);
  if (result.skipped.length) parts.push(`<p><strong>⛔ ${esc(t('items_not_added'))}</strong><br>${result.skipped.map((s) => `${esc(s.name)} — ${esc(s.reason)}`).join('<br>')}</p>`);
  if (!parts.length) parts.push(`<p class="muted">${esc(t('no_orders_yet'))}</p>`);
  await openDialog({ title: t(titleKey), bodyHtml: parts.join(''), actions: [{ id: 'ok', label: t('close'), cls: 'primary' }] });
}
$('usual-btn').addEventListener('click', async () => {
  const residentId = selectedSeatResidentId();
  if (!residentId) { $('order-error').textContent = '“The usual” needs a resident seat, not a guest seat.'; return; }
  const seat = state.party.seats.find((s) => s.id === $('order-seat').value);
  const favs = (seat.resident && seat.resident.favorites) || [];
  if (!favs.length) { $('order-error').textContent = 'No favorites saved for this resident yet.'; return; }
  await ensureMenuAll();
  const candidates = favs.map((f) => {
    const known = (state.menuAll || []).find((m) => m.id === f.menu_item_id);
    return { menu_item_id: f.menu_item_id, name: known ? known.name : f.menu_item_id, quantity: 1 };
  });
  $('order-error').textContent = '';
  await showAddReport('usual_title', addItemsWithReport(candidates, seat));
});
$('repeat-btn').addEventListener('click', async () => {
  const residentId = selectedSeatResidentId();
  if (!residentId) { $('order-error').textContent = 'Quick-repeat needs a resident seat.'; return; }
  const last = await api(`/residents/${residentId}/last-order`).catch(() => null);
  if (!last || !last.items.length) { $('order-error').textContent = 'No previous order found for this resident.'; return; }
  const seat = state.party.seats.find((s) => s.id === $('order-seat').value);
  const candidates = last.items.map((i) => ({ menu_item_id: i.menu_item_id, name: i.item_name, quantity: i.quantity || 1, modifiers: i.modifiers || '', special_instructions: i.special_instructions || '', course: i.course || 1 }));
  $('order-error').textContent = '';
  await showAddReport('repeat_title', addItemsWithReport(candidates, seat));
});
async function sendOrder(override, keyOverride) {
  const payload = { party_id: state.party.id, order_type: $('order-type').value, items: state.cart.map((c) => ({ seat_id: c.seat_id, menu_item_id: c.menu_item_id, quantity: c.quantity, modifiers: c.modifiers, special_instructions: c.special_instructions, course: c.course || 1 })) };
  // Phase 3 (RD-158/RD-166): every send carries its idempotency
  // key — the same key across an override retry of this send, so
  // no path can create the order twice.
  payload.client_key = keyOverride || state.overrideKey || sendKeyForCart();
  if (override) payload.override = override;
  return api('/orders', { method: 'POST', body: payload });
}
function showNotSent(kind, payload, label) {
  addPendingSend({ kind, client_key: payload.client_key, payload, label, at: new Date().toISOString() });
  toast(`⏳ ${t('not_sent')} — ${t('not_sent_body')}`, 'error', 8000);
}
$('order-send').addEventListener('click', async () => {
  const btn = $('order-send');
  $('order-error').textContent = '';
  if (!state.cart.length) { $('order-error').textContent = 'Add at least one item before sending.'; return; }
  // Wave 11: the button shows the send is in flight until the server
  // confirms — an order still counts only on that confirmation.
  setBusy(btn, true, state.lang === 'es' ? 'Enviando…' : 'Sending…');
  try {
    const sent = await sendOrder(null);
    toast(t('order_sent'));
    // Phase 2 (RD-150): cautions never block, but they ARE recorded —
    // say so, with the first reason, so the server knows what the
    // kitchen will see on the order.
    if (sent.cautions && sent.cautions.length) {
      const first = sent.cautions[0];
      toast(`${t('cautions_recorded')} ${first.item_name} — ${first.conflicts[0] ? first.conflicts[0].detail : ''}`, 'info', 7000);
    }
    state.cart = []; state.party = null; state.seats = [];
    state.overrideKey = null;
    clearDraft();
    $('order-card').hidden = true; renderSeats();
    document.querySelector('[data-tab="home"]').click(); loadServerHome();
  } catch (e) {
    if (isNetworkError(e)) {
      // RD-166: no answer is not a refusal — the send is pending
      // on this device, marked Not sent, retryable with its key.
      const key = state.overrideKey || sendKeyForCart();
      const payload = { party_id: state.party.id, order_type: $('order-type').value, items: state.cart.map((c) => ({ seat_id: c.seat_id, menu_item_id: c.menu_item_id, quantity: c.quantity, modifiers: c.modifiers, special_instructions: c.special_instructions, course: c.course || 1 })), client_key: key };
      showNotSent('table', payload, state.party ? `${state.party.meal_period} · ${state.cart.length} item(s)` : '');
      $('order-error').textContent = `⏳ ${t('not_sent')}: ${t('not_sent_body')}`;
    } else if (e.status === 422 && e.data.blocked) {
      state.lastBlocked = e.data.blocked;
      $('override-detail').innerHTML = e.data.blocked.map((b) => `<p><strong>Seat ${b.seat_number} — ${esc(b.item_name)}</strong><br>${b.conflicts.map((c) => esc(c.detail)).join('<br>')}</p>`).join('')
        + ((e.data.cautions || []).length ? `<p><strong>⚠ ${esc(t('cautions_heading'))}</strong><br>${e.data.cautions.map((c) => `${esc(c.item_name)}: ${c.conflicts.map((x) => esc(x.detail)).join(' ')}`).join('<br>')}</p>` : '');
      $('override-reason').value = '';
      $('override-modal').hidden = false;
    } else { $('order-error').textContent = e.message; }
  } finally { setBusy(btn, false); }
});
$('override-cancel').addEventListener('click', () => { $('override-modal').hidden = true; $('override-error').textContent = ''; state.overrideKey = null; });
$('override-confirm').addEventListener('click', async () => {
  const btn = $('override-confirm');
  $('override-error').textContent = '';
  // Phase 2 (RD-151): no reason, no override — the reason is typed
  // here and kept in the permanent override log.
  const reason = $('override-reason').value.trim();
  if (!reason) { $('override-error').textContent = t('override_reason_required'); $('override-reason').focus(); return; }
  setBusy(btn, true, 'Sending…');
  try {
    await sendOrder({ login_name: $('override-login').value.trim(), password: $('override-pass').value, reason });
    $('override-modal').hidden = true;
    toast(t('override_sent'));
    state.cart = []; state.party = null; state.seats = [];
    state.overrideKey = null;
    clearDraft();
    $('order-card').hidden = true; renderSeats();
    document.querySelector('[data-tab="home"]').click(); loadServerHome();
  } catch (e) {
    if (isNetworkError(e)) {
      // RD-166: the override send lost its connection. It is NOT
      // queued: a pending record would have to store the manager's
      // password on the device, and credentials never persist here.
      // The order stays an unsent draft; the manager re-enters the
      // override when the connection is back.
      $('override-modal').hidden = true;
      state.overrideKey = null;
      saveDraft();
      toast(`⏳ ${t('not_sent')} — ${t('not_sent_body')}`, 'error', 8000);
      $('order-error').textContent = `⏳ ${t('not_sent')}: ${t('not_sent_body')}`;
    } else { $('override-error').textContent = e.message; }
  }
  finally { setBusy(btn, false); }
});

// ---------------- Kitchen ----------------
async function loadKitchen() {
  if ($('view-kitchen').hidden) return;
  if (!$('kds-tickets').innerHTML) $('kds-tickets').innerHTML = skeletonRows(3);
  // Wave 11: the load line, the tickets, and the 86 board are
  // independent — start all three fetches now and render each as
  // its own data lands, instead of chaining them in sequence.
  const loadP = api('/kitchen/load').then((load) => {
    $('kds-load').textContent = `Open tickets: ${load.open_tickets} (sent ${load.by_status.sent}, preparing ${load.by_status.preparing}, ready ${load.by_status.ready})` +
      (load.avg_prep_minutes_today != null ? ` · Average prep today: ${load.avg_prep_minutes_today} min` : '');
  }).catch(() => { $('kds-load').textContent = 'Load unavailable.'; });
  const params = new URLSearchParams({ scope: 'kitchen' });
  if ($('kds-station').value) params.set('station', $('kds-station').value);
  if ($('kds-venue').value) params.set('venue', $('kds-venue').value);
  const menuP = api('/menu').catch(() => []);
  const tickets = await api(`/orders?${params.toString()}`).catch(() => []);
  state.kdsTickets = tickets;
  // Wave 8: dark control-room tickets with oversized age, grouped into
  // station lanes when no single station is chosen — each lane shows
  // only its own items, the way a real KDS splits the line. Action
  // buttons ride on the first lane a ticket appears in.
  const kdsTicket = (o, onlyStation, withActions) => {
    const mins = Math.max(0, Math.round((Date.now() - new Date(o.sent_at)) / 60000));
    const shown = onlyStation ? o.items.filter((i) => (i.station || 'kitchen') === onlyStation) : o.items;
    const items = shown.map((i) => {
      const allergy = i.resident_allergies && i.resident_allergies.length && i.allergen_tags.some((a) => i.resident_allergies.includes(a))
        ? ' <span class="badge allergy">⚠ ALLERGY ITEM</span>' : '';
      const station = !onlyStation && i.station && i.station !== 'kitchen' ? ` <span class="badge station st-${esc(i.station)}">${esc(i.station)}</span>` : '';
      // Phase 2 (RD-153): a diet-changed, now-blocked item is flagged
      // on its own line, in words the line cannot miss.
      const dietFlag = i.diet_alert === 'blocked' ? ` <span class="badge allergy">⛔ ${esc(t('diet_alert_banner'))}</span>` : '';
      // Phase 3 (RD-159): a substitution is printed on the ticket —
      // the kitchen cooks the dish on the right of the arrow.
      const subNote = i.substituted_from_name ? ` <span class="sub-note">${esc(t('subbed'))}: ${esc(i.substituted_from_name)} → ${esc(i.item_name)}</span>` : '';
      return `Seat ${i.seat_number} (${esc(i.resident_name || i.guest_label || 'Guest')}): ${i.quantity}× ${esc(i.item_name)}${subNote}${station}${i.course > 1 ? ` · course ${i.course}${i.course_status === 'held' ? ' <span class="badge allergy">HELD — do not fire yet</span>' : ''}` : ''}${allergy}${dietFlag}${i.modifiers ? ` — ${esc(i.modifiers)}` : ''}${i.special_instructions ? ` — “${esc(i.special_instructions)}”` : ''}${i.dietary_override ? ' <span class="badge allergy">Manager override</span>' : ''}`;
    }).join('<br>');
    const heldCourses = [...new Set(o.items.filter((i) => i.course_status === 'held').map((i) => i.course))];
    const next = o.status === 'sent' ? 'preparing' : o.status === 'preparing' ? 'ready' : null;
    // Phase 2 (RD-153/RD-154): ticket-level safety actions — the
    // diet-change banner with the manager's resolve, and the allergy
    // confirmation the ready transition now requires.
    const alertHtml = withActions && o.diet_alert ? `<div class="diet-alert-banner" role="alert">⛔ ${esc(t('diet_alert_banner'))}${state.me && state.me.role === 'manager' ? ` <button class="btn small danger" data-resolve-alert="${o.id}">${esc(t('resolve_flag'))}</button>` : ''}</div>` : '';
    const allergyHtml = withActions && o.has_allergy_items
      ? (o.allergy_confirmed
        ? `<div class="allergy-confirmed">✓ ${esc(t('allergy_confirmed_by'))} ${esc(o.allergy_confirmed_by_name || '')}</div>`
        : `<div class="allergy-confirm-row"><button class="btn small danger" data-allergy-confirm="${o.id}">⚠ ${esc(t('allergy_confirm'))}</button></div>`)
      : '';
    const actions = withActions ? (next ? `<button class="btn primary small" data-adv="${o.id}:${next}">Mark ${next}</button> ` : '') +
      // Phase 3 (RD-160): undo for the last status change — the
      // server offers it only where its state machine allows it.
      (o.can_undo ? `<button class="btn small" data-undo="${o.id}">↩ ${esc(t('undo'))}</button> ` : '') +
      heldCourses.map((c) => `<button class="btn small" data-fire="${o.id}:${c}">Fire course ${c}</button> `).join('') +
      (feat('printed_tickets') ? `<button class="btn small" data-print="${o.id}">${icon('print')} Print ticket</button> ` : '') +
      `<button class="btn small" data-cancel="${o.id}">Cancel</button>` : '';
    return `<div class="ticket ${o.age_band}"><div class="t-head"><span class="t-table">${esc(o.table_label || 'Table')}</span><span class="age" data-age-from="${esc(o.sent_at)}">${mins} min</span><span class="status">${esc(o.status)}</span></div>` +
      `<div class="muted">Server ${esc(o.server_name || '')}${o.order_type === 'in_room' ? ' · <span class="badge">In-room tray</span>' : ''}</div>${alertHtml}${allergyHtml}<div class="t-items">${items}</div>${actions}</div>`;
  };
  if (!tickets.length) {
    $('kds-tickets').innerHTML = ResiView.emptyState('🍳', 'The kitchen is clear', 'No open tickets right now. The moment a server sends an order, its ticket lands here — oldest first, with allergen flags and course holds.', '');
  } else if ($('kds-station').value) {
    $('kds-tickets').innerHTML = tickets.map((o) => kdsTicket(o, null, true)).join('');
  } else {
    const stationOrder = ['kitchen', 'grill', 'salad', 'bar', 'dessert'];
    const lanes = stationOrder
      .map((st) => ({ st, list: tickets.filter((o) => o.items.some((i) => (i.station || 'kitchen') === st)) }))
      .filter((l) => l.list.length);
    const acted = new Set();
    $('kds-tickets').innerHTML = `<div class="kds-lanes">${lanes.map((l) =>
      `<section class="kds-lane"><div class="kds-lane-head st-${l.st}">${esc(l.st)}<span class="lane-count">${l.list.length}</span></div>` +
      l.list.map((o) => { const first = !acted.has(o.id); acted.add(o.id); return kdsTicket(o, l.st, first); }).join('') + '</section>').join('')}</div>`;
  }
  document.querySelectorAll('[data-adv]').forEach((b) => b.addEventListener('click', () => { const [id, to] = b.dataset.adv.split(':'); advanceStatus(id, to); }));
  document.querySelectorAll('[data-undo]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await api(`/orders/${b.dataset.undo}/undo-status`, { method: 'POST', body: {} });
      toast(t('undo_done'));
      loadKitchen();
    } catch (e) { toast(e.message, 'error'); }
  }));
  // Phase 3 (RD-161): the all-day count — dishes on today's orders,
  // counted server-side in the facility timezone.
  api('/kitchen/all-day').then((d) => {
    const box = $('kds-allday');
    if (!box) return;
    box.innerHTML = `<h3>📋 ${esc(t('all_day'))} — ${d.total_items} ${esc(t('all_day_items'))}</h3>` +
      (d.items.length ? `<div class="allday-grid">${d.items.map((i) => `<span class="allday-chip"><strong>${i.quantity}×</strong> ${esc(i.name)} <span class="muted">(${i.orders})</span></span>`).join('')}</div>` : `<p class="muted">${esc(t('no_orders_yet'))}</p>`);
  }).catch(() => {});
  // Phase 3 (RD-161): sound snapshot — a ticket id the kitchen has
  // not seen, or one crossing into the late band, beeps IF the
  // kitchen turned sound on. Color and text always carry the
  // signal on their own; the beep is only ever an extra.
  {
    const prev = state.kdsSnapshot;
    const hadPrev = Object.keys(prev).length > 0;
    const nextSnap = {};
    let beeps = 0;
    for (const o of tickets) {
      nextSnap[o.id] = o.age_band;
      if (!state.kdsSound) continue;
      if (hadPrev && prev[o.id] === undefined) beeps = Math.max(beeps, 1);
      else if (prev[o.id] && prev[o.id] !== 'late' && o.age_band === 'late') beeps = 2;
    }
    state.kdsSnapshot = nextSnap;
    if (beeps) kdsBeep(beeps);
  }
  document.querySelectorAll('[data-resolve-alert]').forEach((b) => b.addEventListener('click', () => resolveDietAlert(b.dataset.resolveAlert)));
  document.querySelectorAll('[data-allergy-confirm]').forEach((b) => b.addEventListener('click', () => confirmAllergyItems(b.dataset.allergyConfirm)));
  document.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', () => advanceStatus(b.dataset.cancel, 'cancelled')));
  document.querySelectorAll('[data-fire]').forEach((b) => b.addEventListener('click', async () => {
    const [id, course] = b.dataset.fire.split(':');
    try { await api(`/orders/${id}/fire-course`, { method: 'POST', body: { course: Number(course) } }); loadKitchen(); }
    catch (e) { toast(e.message, 'error'); }
  }));
  document.querySelectorAll('[data-print]').forEach((b) => b.addEventListener('click', () => printTicket(b.dataset.print)));
  const menu = await menuP;
  $('kds-86').innerHTML = menu.map((i) => `<button class="btn small kds-86btn ${i.is_86d ? 'danger' : ''}" data-86="${i.id}:${i.is_86d ? '0' : '1'}">${esc(i.name)} (${esc(i.meal_period)})${i.is_86d ? ' — 86’d' : ''}</button>`).join(' ');
  document.querySelectorAll('[data-86]').forEach((b) => b.addEventListener('click', async () => {
    const [id, val] = b.dataset['86'].split(':');
    await api(`/menu/${id}`, { method: 'PATCH', body: { is_86d: val === '1' } }).catch((e) => toast(e.message, 'error'));
    loadKitchen();
  }));
  await loadP;
}
$('kds-station').addEventListener('change', loadKitchen);
$('kds-venue').addEventListener('change', loadKitchen);
// Phase 3 (RD-161): the kitchen sound toggle + the beep itself — a
// WebAudio tone generated in code (no sound files), off by default,
// remembered per device. Browsers only allow audio after a user
// gesture, so the context is created/resumed on the toggle click.
let kdsAudioCtx = null;
function kdsBeep(times) {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    kdsAudioCtx = kdsAudioCtx || new AC();
    if (kdsAudioCtx.state === 'suspended') kdsAudioCtx.resume();
    const t0 = kdsAudioCtx.currentTime;
    for (let n = 0; n < times; n += 1) {
      const osc = kdsAudioCtx.createOscillator();
      const gain = kdsAudioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, t0 + n * 0.25);
      gain.gain.exponentialRampToValueAtTime(0.16, t0 + n * 0.25 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + n * 0.25 + 0.2);
      osc.connect(gain);
      gain.connect(kdsAudioCtx.destination);
      osc.start(t0 + n * 0.25);
      osc.stop(t0 + n * 0.25 + 0.22);
    }
  } catch { /* sound is an extra signal only — never break the KDS for it */ }
}
function renderKdsSoundToggle() {
  const b = $('kds-sound');
  if (!b) return;
  b.textContent = `🔔 ${t('kds_sound')}: ${state.kdsSound ? 'On' : 'Off'}`;
  b.setAttribute('aria-pressed', String(state.kdsSound));
}
$('kds-sound').addEventListener('click', () => {
  state.kdsSound = !state.kdsSound;
  storeSet('rd-kds-sound', state.kdsSound ? '1' : '0');
  renderKdsSoundToggle();
  if (state.kdsSound) kdsBeep(1);
});
// The age numbers keep counting between polls — text only; band
// changes arrive with the digest-driven reload.
setInterval(() => {
  document.querySelectorAll('[data-age-from]').forEach((el) => {
    el.textContent = `${Math.max(0, Math.round((Date.now() - new Date(el.dataset.ageFrom)) / 60000))} min`;
  });
}, 30000);
// Printed ticket fallback (upgraded in Wave 7): a print-styled copy of
// one ticket in a new window — allergen banner first, items grouped by
// station, course and seat on every line (the facility's choice — plan
// checklist, kitchen section).
function printTicket(orderId) {
  const o = state.kdsTickets.find((t) => t.id === orderId);
  if (!o) return;
  const w = window.open('', '_blank', 'width=460,height=680');
  if (!w) { toast(t('popup_blocked'), 'error'); return; }
  const isAllergyItem = (i) => i.resident_allergies && i.resident_allergies.length && i.allergen_tags.some((a) => i.resident_allergies.includes(a));
  const allergyItems = o.items.filter(isAllergyItem);
  const banner = allergyItems.length
    ? `<div class="allergen-banner">⚠ ALLERGEN ON THIS TICKET<br>${allergyItems.map((i) => `Seat ${i.seat_number} (${esc(i.resident_name || 'Guest')}): ${esc(i.item_name)} — allergen: ${esc(i.allergen_tags.filter((a) => i.resident_allergies.includes(a)).join(', '))}`).join('<br>')}</div>`
    : '';
  const stations = [...new Set(o.items.map((i) => i.station || 'kitchen'))];
  const sections = stations.map((st) => {
    const rows = o.items.filter((i) => (i.station || 'kitchen') === st).map((i) =>
      `<tr><td class="c-seat">${i.seat_number}</td><td class="c-who">${esc(i.resident_name || i.guest_label || 'Guest')}</td><td>${i.quantity}× <strong>${esc(i.item_name)}</strong>${i.substituted_from_name ? ` <span class="flag">SUBBED: ${esc(i.substituted_from_name)} → ${esc(i.item_name)}</span>` : ''}${isAllergyItem(i) ? ' <span class="flag">⚠ ALLERGEN</span>' : ''}${i.dietary_override ? ' <span class="flag">MANAGER OVERRIDE</span>' : ''}<br><span class="sub">Course ${i.course || 1}${i.course_status === 'held' ? ' — HELD, do not fire yet' : ''}${i.modifiers ? ` · ${esc(i.modifiers)}` : ''}${i.special_instructions ? ` · “${esc(i.special_instructions)}”` : ''}</span></td></tr>`).join('');
    return `<h2 class="station-h">${esc(st)}</h2><table>${rows}</table>`;
  }).join('');
  const css = `@page{margin:10mm}body{font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#000;margin:0}h1{font-size:21px;margin:0 0 2px}.meta{font-size:13px;margin:0 0 10px}.allergen-banner{border:3px solid #000;background:#eee;font-weight:700;font-size:15px;padding:8px 10px;margin:0 0 12px;line-height:1.5}.station-h{font-size:13px;text-transform:uppercase;letter-spacing:.12em;border-bottom:2px solid #000;padding-bottom:2px;margin:14px 0 4px}table{border-collapse:collapse;width:100%}td{border-bottom:1px dashed #999;padding:5px 4px;vertical-align:top}.c-seat{width:34px;font-weight:700;font-size:16px}.c-who{width:110px}.flag{font-weight:800}.sub{font-size:12.5px}.foot{margin-top:14px;font-size:12px}`;
  w.document.write(`<!DOCTYPE html><html><head><title>Ticket — ${esc(o.table_label || 'Table')}</title><style>${css}</style></head><body><h1>${esc(o.table_label || 'Table')} — ${esc(o.meal_period || '')}</h1><p class="meta">Server: ${esc(o.server_name || '')} · Status: ${esc(o.status)} · Sent: ${esc(new Date(o.sent_at).toLocaleTimeString())}${o.order_type === 'in_room' ? ' · IN-ROOM TRAY' : ''}</p>${banner}${sections}<p class="foot">Printed ticket — the kitchen display remains the live record.</p><script>window.onload=()=>window.print()<\/script></body></html>`);
  w.document.close();
}

// ---------------- Manager ----------------
// Wave 7: manager home — tiles computed by GET /reports/dashboard from
// today's real order, audit, and staff rows. Nothing here is estimated.
async function loadManagerHome() {
  const box = $('mtab-home');
  const d = await api('/reports/dashboard').catch(() => null);
  if (!d) { box.innerHTML = '<h2>Today at a glance</h2><p class="muted">Dashboard unavailable.</p>'; return; }
  const bs = d.by_status || {};
  const statusLine = ['sent', 'preparing', 'ready', 'served', 'out_for_delivery', 'delivered', 'cancelled']
    .filter((s) => bs[s]).map((s) => `${bs[s]} ${s.replace(/_/g, ' ')}`).join(' · ') || 'No orders yet today';
  const a = d.alerts || {};
  const alertCount = (a.dietary_overrides_today || 0) + (a.locked_accounts || []).length + (a.residents_without_order_today || []).length;
  box.innerHTML = `<h2>Today at a glance — ${esc(d.date)}</h2>
    <div class="tiles">
      <div class="tile"><div class="tile-head">${icon('orders')} Orders today</div><div class="tile-num">${d.total_orders}</div><div class="tile-sub">${esc(statusLine)}</div></div>
      <div class="tile"><div class="tile-head">${icon('covers')} Covers served</div><div class="tile-num">${d.covers_served}</div><div class="tile-sub">Seats with items on orders served or delivered</div></div>
      <div class="tile"><div class="tile-head">${icon('clock')} Avg send → ready</div><div class="tile-num">${d.avg_send_to_ready_minutes != null ? `${d.avg_send_to_ready_minutes} min` : '—'}</div><div class="tile-sub">${d.open_tickets} ticket(s) open in the kitchen now</div></div>
      <div class="tile ${alertCount ? 'alert' : ''}"><div class="tile-head">${icon('alert')} Open alerts</div><div class="tile-num">${alertCount}</div><div class="tile-sub">Overrides, locked accounts, residents with no order yet</div></div>
    </div>
    ${(() => { const dn = ResiView.donutCss(bs); return `<h3>Orders by status — today</h3><div class="charts">
      <div class="donut-wrap"><div class="donut" style="${dn.css}"><div class="donut-hole"><span class="dh-num">${dn.total}</span><span class="dh-label">orders</span></div></div>
      <div class="donut-legend">${dn.entries.map(([k, v]) => `<span class="dl-row"><span class="floor-dot" style="background:${(ResiView.STATUS_META[k] || {}).color || '#8a9a8d'}"></span>${esc((ResiView.STATUS_META[k] || {}).label || k)}<b>${v}</b></span>`).join('') || '<span class="muted">No orders yet today</span>'}</div></div>
      <div>${ResiView.barRowsHtml(bs, esc)}</div></div>`; })()}
    <h3>Needs attention</h3>
    ${(a.locked_accounts || []).length ? a.locked_accounts.map((x) => `<div class="result-row"><div>🔒 <strong>${esc(x.full_name)}</strong> (${esc(x.login_name)}) is locked out after too many failed sign-ins. Reset their password under Staff &amp; roster to unlock.</div></div>`).join('') : ''}
    ${a.dietary_overrides_today ? `<div class="result-row"><div>⛔ ${a.dietary_overrides_today} dietary override(s) today — see the override log under Reports.</div></div>` : ''}
    ${(a.residents_without_order_today || []).length ? `<div class="result-row"><div>🍽️ No order yet today for: ${a.residents_without_order_today.map((r) => `${esc(r.name)} (Apt ${esc(r.apartment_number)})`).join(', ')} — worth a check-in at the next meal.</div></div>` : '<div class="result-row"><div>Every resident has an order today.</div></div>'}
    <p><button class="btn" id="dash-refresh">${icon('check')} Refresh</button> <a class="btn" href="/board.html" target="_blank" rel="noopener">${icon('board')} Open the dining-room menu board</a></p>
    <div id="gs-box">${skeletonRows(2)}</div>`;
  $('dash-refresh').addEventListener('click', loadManagerHome);
  loadGettingStarted();
}

// Wave 9: getting-started checklist + demo data tools on the manager
// Home. The checklist is computed by the API from real rows (demo
// records never count toward the real steps), and each unfinished
// step jumps to the tab that completes it. The demo panel loads the
// fictional seed dataset into this live facility — every record
// flagged as demo — and removes exactly those records again.
async function loadGettingStarted() {
  const box = $('gs-box');
  if (!box) return;
  const [gs, demo] = await Promise.all([
    api('/manager/getting-started').catch(() => null),
    api('/demo-data').catch(() => null),
  ]);
  if (!gs) { box.innerHTML = ''; return; }
  const tabFor = { residents: 'residents', menu: 'menu', tables: 'settings', staff: 'staff', first_order: 'home' };
  const stepsHtml = gs.steps.map((s) => `<div class="gs-step ${s.done ? 'done' : ''}">
      <span class="gs-mark">${s.done ? icon('check') : ''}</span>
      <div class="gs-main"><div class="gs-label">${esc(s.label)}${s.done ? ` <span class="muted">(${s.count})</span>` : ''}</div>
      <div class="muted">${esc(s.hint)}</div></div>
      ${s.done ? '' : `<button class="btn small" data-gs-go="${tabFor[s.id]}">Go</button>`}
    </div>`).join('');
  const demoCounts = demo && demo.loaded
    ? Object.entries(demo.counts).filter(([, n]) => n > 0).map(([t, n]) => `${n} ${t.replace(/_/g, ' ')}`).join(' · ')
    : '';
  box.innerHTML = `<h3>Getting started — ${gs.done_count} of ${gs.steps.length} done</h3>
    ${gs.all_done ? '<p class="ok-note">Your dining room is set up. Everything below is live and ready for service.</p>' : stepsHtml}
    <div class="demo-panel">
      <div class="dp-main"><div class="dp-title">🧪 Explore with demo data</div>
      <p class="muted">Load the fictional demo dining room — residents, menus, staff logins, and meal plans, all clearly flagged as demo — to explore every screen with real-looking content. Removing it deletes exactly those records and nothing else; your own residents, menus, and staff are never touched.</p>
      ${demo && demo.loaded ? `<p><span class="badge party">Demo data is loaded</span> <span class="muted">${esc(demoCounts)}</span></p>` : ''}
      </div>
      ${demo && demo.loaded
        ? '<button class="btn danger" id="demo-remove">Remove demo data</button>'
        : '<button class="btn primary" id="demo-load">Load demo data</button>'}
      <span id="demo-msg" class="muted" role="status"></span>
    </div>`;
  box.querySelectorAll('[data-gs-go]').forEach((b) => b.addEventListener('click', () => {
    const tab = document.querySelector(`#view-manager [data-mtab="${b.dataset.gsGo}"]`);
    if (tab) tab.click();
  }));
  const loadBtn = $('demo-load');
  if (loadBtn) loadBtn.addEventListener('click', async () => {
    loadBtn.disabled = true;
    $('demo-msg').textContent = 'Loading demo data…';
    try {
      const res = await api('/demo-data/load', { method: 'POST' });
      const total = Object.values(res.inserted || {}).reduce((a, n) => a + n, 0);
      $('demo-msg').textContent = `Loaded ${total} demo records. The amber demo banner is on — everything flagged demo can be removed in one click.`;
      state.settings = await api('/settings').catch(() => state.settings);
      if (state.settings && state.settings.demo_data) $('demo-banner').hidden = false;
      loadManagerHome();
    } catch (e) { $('demo-msg').textContent = e.message; loadBtn.disabled = false; }
  });
  const removeBtn = $('demo-remove');
  if (removeBtn) removeBtn.addEventListener('click', async () => {
    if (!(await dlgConfirm(t('confirm_demo_remove'), { title: t('remove'), danger: true, confirmLabel: t('remove') }))) return;
    removeBtn.disabled = true;
    $('demo-msg').textContent = 'Removing demo data…';
    try {
      const res = await api('/demo-data/remove', { method: 'POST' });
      const total = Object.values(res.removed || {}).reduce((a, n) => a + n, 0);
      const retired = Object.values(res.fallback || {}).reduce((a, n) => a + n, 0);
      $('demo-msg').textContent = `Removed ${total} demo records${retired ? `; ${retired} record(s) that live orders referenced were retired (hidden) instead of deleted, so order history stays intact` : ''}.`;
      state.settings = await api('/settings').catch(() => state.settings);
      if (state.settings) $('demo-banner').hidden = !state.settings.demo_data;
      loadManagerHome();
    } catch (e) { $('demo-msg').textContent = e.message; removeBtn.disabled = false; }
  });
}

// ---------------- Menu cycle planner (Wave 9, manager) ----------------
// A cycle is a rotation of 1–6 weeks. The manager assigns existing
// menu items to day-of-cycle + meal period slots; while a cycle is
// active, the daily menu everywhere (order entry, kitchen, family
// menu, dining-room board) resolves from it. The API does the date
// math; this screen only collects assignments and previews results.
async function loadCycles() {
  const box = $('mtab-cycles');
  if (!feat('menu_cycle_planner')) {
    box.innerHTML = `<h2>Menu cycles</h2>` + ResiView.emptyState('🗓️', 'The menu cycle planner is turned off', 'Turn it on under Features & Plugins to plan rotating menus. While it is off, every screen shows the full menu.', '');
    return;
  }
  box.innerHTML = `<h2>Menu cycles</h2>${skeletonRows(3)}`;
  const [cycleList, menuAll] = await Promise.all([
    api('/menu-cycles').catch(() => null),
    ensureMenuAll(),
  ]);
  if (!cycleList) { box.innerHTML = '<h2>Menu cycles</h2><p class="muted">The planner could not be loaded.</p>'; return; }
  if (!state.cycleSel || !cycleList.some((c) => c.id === state.cycleSel)) {
    const active = cycleList.find((c) => c.active);
    state.cycleSel = active ? active.id : (cycleList[0] ? cycleList[0].id : null);
  }
  const sel = cycleList.find((c) => c.id === state.cycleSel) || null;
  const today = new Date().toISOString().slice(0, 10);
  const dayLabel = (cycle, dayIndex) => {
    const d = new Date(`${cycle.start_date}T12:00:00`);
    d.setDate(d.getDate() + dayIndex);
    return `Week ${Math.floor(dayIndex / 7) + 1} · ${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}`;
  };
  const slotItems = (cycle, dayIndex, period) => {
    const slot = cycle.slots.find((s) => s.day_index === dayIndex && s.meal_period === period);
    return slot ? slot.menu_item_ids : [];
  };
  box.innerHTML = `<h2>Menu cycles</h2>
    <p class="muted">Plan a rotating menu once, and the dining room runs on it: while a cycle is <strong>active</strong>, the menu on order entry, the kitchen screen, the family menu, and the dining-room board for each day comes from that day's slots. Dishes not assigned to a day do not appear that day. Dietary hard stops and meal-plan rules apply to cycle dishes exactly as they do to the full menu.</p>
    <h3>Create a cycle</h3>
    <div class="row"><label>Cycle name <input id="cy-name" placeholder="Cycle name (e.g., Spring rotation)"></label><label>Length <select id="cy-weeks">${[1, 2, 3, 4, 5, 6].map((n) => `<option value="${n}" ${n === 4 ? 'selected' : ''}>${n} week${n > 1 ? 's' : ''}</option>`).join('')}</select></label><label>Starts <input id="cy-start" type="date" value="${today}"></label></div>
    <button class="btn primary" id="cy-create">Create cycle</button> <span id="cy-msg" class="muted"></span>
    ${cycleList.length ? `<h3>Your cycles</h3>` + cycleList.map((c) => `<div class="result-row"><div><strong>${esc(c.name)}</strong> · ${c.length_weeks} week(s) · starts ${esc(c.start_date)} · ${c.slots.reduce((a, s) => a + s.menu_item_ids.length, 0)} dish assignment(s) ${c.active ? '<span class="badge">Active — the dining room is running on this cycle</span>' : ''}</div>
      <span><button class="btn small" data-cy-edit="${c.id}">${sel && sel.id === c.id ? 'Editing below' : 'Edit days'}</button>
      ${c.active ? `<button class="btn small" data-cy-active="${c.id}:0">Deactivate</button>` : `<button class="btn small" data-cy-active="${c.id}:1">Make active</button>`}
      <button class="btn small danger" data-cy-del="${c.id}">Delete</button></span></div>`).join('') : ResiView.emptyState('🗓️', 'No menu cycles yet', 'Create your first cycle above, then assign dishes to its days. Until a cycle is active, every screen shows the full menu.', '')}
    ${sel ? `<h3>Days — ${esc(sel.name)}</h3>
    <p class="muted">Pick the dishes for each day and meal, then save that meal. A meal with no dishes saved shows nothing that day — that is how a closed or special-service day is planned.</p>
    ${Array.from({ length: sel.total_days }, (_, d) => `<div class="cycle-day"><div class="cy-day-head">${dayLabel(sel, d)}</div>` +
      ['breakfast', 'lunch', 'dinner'].map((p) => {
        const chosen = slotItems(sel, d, p);
        const options = menuAll.filter((i) => i.meal_period === p);
        return `<div class="cy-slot"><span class="cy-period">${esc(p)}</span><select multiple size="4" id="cy-slot-${d}-${p}" aria-label="Day ${d + 1} ${p} dishes">${options.map((i) => `<option value="${i.id}" ${chosen.includes(i.id) ? 'selected' : ''}>${esc(i.name)}</option>`).join('')}</select><button class="btn small" data-cy-save="${d}:${p}">Save ${esc(p)}</button></div>`;
      }).join('') + '</div>').join('')}
    <h3>Preview any day</h3>
    <div class="row"><label>Date <input id="cy-prev-date" type="date" value="${today}"></label><button class="btn" id="cy-preview">Preview this day</button></div>
    <div id="cy-prev-out"></div>` : ''}`;
  $('cy-create').addEventListener('click', async () => {
    try {
      const created = await api('/menu-cycles', { method: 'POST', body: { name: $('cy-name').value, length_weeks: Number($('cy-weeks').value), start_date: $('cy-start').value } });
      state.cycleSel = created.id;
      loadCycles();
    } catch (e) { $('cy-msg').textContent = e.message; }
  });
  box.querySelectorAll('[data-cy-edit]').forEach((b) => b.addEventListener('click', () => { state.cycleSel = b.dataset.cyEdit; loadCycles(); }));
  box.querySelectorAll('[data-cy-active]').forEach((b) => b.addEventListener('click', async () => {
    const [id, val] = b.dataset.cyActive.split(':');
    try { await api(`/menu-cycles/${id}`, { method: 'PATCH', body: { active: val === '1' } }); loadCycles(); }
    catch (e) { toast(e.message, 'error'); }
  }));
  box.querySelectorAll('[data-cy-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await dlgConfirm(t('confirm_cycle_delete'), { title: t('remove'), danger: true, confirmLabel: t('remove') }))) return;
    try { await api(`/menu-cycles/${b.dataset.cyDel}`, { method: 'DELETE' }); if (state.cycleSel === b.dataset.cyDel) state.cycleSel = null; loadCycles(); }
    catch (e) { toast(e.message, 'error'); }
  }));
  box.querySelectorAll('[data-cy-save]').forEach((b) => b.addEventListener('click', async () => {
    const [day, period] = b.dataset.cySave.split(':');
    const select = $(`cy-slot-${day}-${period}`);
    const ids = [...select.selectedOptions].map((o) => o.value);
    try {
      await api(`/menu-cycles/${sel.id}/slots`, { method: 'PUT', body: { day_index: Number(day), meal_period: period, menu_item_ids: ids } });
      b.textContent = 'Saved ✓';
      setTimeout(loadCycles, 600);
    } catch (e) { toast(e.message, 'error'); }
  }));
  const prevBtn = $('cy-preview');
  if (prevBtn) prevBtn.addEventListener('click', async () => {
    const out = $('cy-prev-out');
    try {
      const data = await api(`/menu-cycles/preview?date=${encodeURIComponent($('cy-prev-date').value)}&cycle_id=${encodeURIComponent(sel.id)}`);
      out.innerHTML = `<p><strong>${esc(data.date)}</strong> falls on <strong>day ${data.position.day_index + 1} of ${data.position.total_days}</strong> of “${esc(data.cycle.name)}” (week ${data.position.week} of ${data.position.total_weeks}, ${esc(data.position.weekday_name)}).</p>` +
        ['breakfast', 'lunch', 'dinner'].map((p) => `<h4>${esc(p)}</h4>` + (data.periods[p].length
          ? data.periods[p].map((i) => `<div class="seat-chip"><span>${esc(i.name)} <span class="muted">(${esc(i.category)})</span>${i.is_86d ? ' <span class="badge allergy">86 today</span>' : ''}</span></div>`).join('')
          : '<p class="muted">No dishes assigned — nothing would be served from the cycle this meal.</p>')).join('');
    } catch (e) { out.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
  });
}

// Wave 7: Features & Plugins — every row is a module that really exists
// in this app; the switch writes the facility setting and the app
// honors it (server modules are refused by the API; interface modules
// lose their controls). See lib/features.js.
async function loadFeatures() {
  const box = $('mtab-features');
  const data = await api('/features').catch(() => null);
  if (!data) { box.innerHTML = '<h2>Features &amp; Plugins</h2><p class="muted">Feature list unavailable.</p>'; return; }
  box.innerHTML = `<h2>Features &amp; Plugins</h2>
    <p class="muted">Optional modules in this ResiDine. Turning a module off takes effect immediately — server-enforced modules are refused by the API itself, and interface modules lose their on-screen controls. Nothing on this list is decorative.</p>` +
    data.features.map((f) => `<div class="feature-row"><div class="f-main"><div class="f-name">${icon('puzzle')} ${esc(f.name)}</div>
      <div class="muted">${esc(f.description)}</div>
      <div><span class="badge">${f.enforcement === 'server' ? 'Enforced by the server' : 'Interface feature'}</span> ${f.id === 'menu_board' ? '<a href="/board.html" target="_blank" rel="noopener">Open the board</a>' : ''}</div></div>
      <label class="switch" title="Turn ${esc(f.name)} on or off"><input type="checkbox" data-feature="${esc(f.id)}" ${f.enabled ? 'checked' : ''}><span class="track"></span></label></div>`).join('') +
    `<p id="feat-msg" class="muted"></p>`;
  box.querySelectorAll('[data-feature]').forEach((input) => input.addEventListener('change', async () => {
    const id = input.dataset.feature;
    try {
      state.settings = await api('/settings', { method: 'PATCH', body: { features: { [id]: input.checked } } });
      $('feat-msg').textContent = `${id} is now ${input.checked ? 'on' : 'off'}.`;
      applyFeatures();
    } catch (e) { $('feat-msg').textContent = e.message; input.checked = !input.checked; }
  }));
}

// ---------------- Phase 1: shared allergen checklist UI (RD-128) --
// One checklist renderer for the dietary form and the menu form,
// fed by GET /allergens — the client keeps no second copy of the
// list. Custom entries are added as rows and travel as
// 'custom:<text>' tokens, exactly as the server stores them.
function severityOptions(selected) {
  return ['mild', 'moderate', 'severe'].map((sv) => `<option value="${sv}" ${selected === sv ? 'selected' : ''}>${esc(t(sv))}</option>`).join('');
}
function customAllergenRowHtml(text, severity, withSeverity) {
  return `<div class="allergen-row custom-row"><span class="al-name">${esc(text)}</span>` +
    (withSeverity ? `<label>${esc(t('severity_label'))} <select data-custom-sev="${esc(text)}">${severityOptions(severity || 'moderate')}</select></label>` : '') +
    `<input type="hidden" data-custom-token="${esc(text)}"><button type="button" class="btn small" data-custom-remove="${esc(text)}">${esc(t('remove'))}</button></div>`;
}
function allergenChecklistHtml(prefix, selected, withSeverity) {
  const list = state.allergens || [];
  const sel = new Set(selected || []);
  const sevMap = {};
  const rows = list.map((a, i) => `<div class="allergen-row"><input type="checkbox" id="${prefix}-al-${i}" data-al-id="${esc(a.id)}" ${sel.has(a.id) ? 'checked' : ''}><label for="${prefix}-al-${i}" class="al-name">${esc(allergenName(a))}</label>` +
    (withSeverity ? `<label>${esc(t('severity_label'))} <select data-sev-for="${esc(a.id)}">${severityOptions((selected && selected.__sev && selected.__sev[a.id]) || 'moderate')}</select></label>` : '') + '</div>').join('');
  for (const det of (selected && selected.__details) || []) sevMap[det.allergen] = det.severity;
  const customs = (selected || []).filter((x) => typeof x === 'string' && x.startsWith('custom:'));
  const customRows = customs.map((tok) => customAllergenRowHtml(tok.slice('custom:'.length), sevMap[tok], withSeverity)).join('');
  return `<div class="allergen-grid" id="${prefix}-grid">${rows}</div><div id="${prefix}-customs">${customRows}</div>
    <div class="row"><label>${esc(t('custom_allergen'))} <input id="${prefix}-custom-new" placeholder="${esc(t('custom_ph'))}"></label><button type="button" class="btn" id="${prefix}-custom-add">${esc(t('add'))}</button></div>`;
}
function wireAllergenChecklist(prefix, root, withSeverity) {
  const wireRemoves = () => root.querySelectorAll('[data-custom-remove]').forEach((b) => b.addEventListener('click', () => { const row = b.closest('.custom-row'); if (row) row.remove(); }));
  wireRemoves();
  const addBtn = root.querySelector(`#${prefix}-custom-add`);
  if (addBtn) addBtn.addEventListener('click', () => {
    const input = root.querySelector(`#${prefix}-custom-new`);
    const text = (input.value || '').trim().toLowerCase();
    if (!text) return;
    root.querySelector(`#${prefix}-customs`).insertAdjacentHTML('beforeend', customAllergenRowHtml(text, 'moderate', withSeverity));
    wireRemoves();
    input.value = '';
  });
}
function readAllergenChecklist(root) {
  const tokens = []; const details = [];
  root.querySelectorAll('[data-al-id]').forEach((cb) => {
    if (!cb.checked) return;
    tokens.push(cb.dataset.alId);
    const sev = root.querySelector(`[data-sev-for="${CSS.escape(cb.dataset.alId)}"]`);
    if (sev) details.push({ allergen: cb.dataset.alId, severity: sev.value });
  });
  root.querySelectorAll('[data-custom-token]').forEach((h) => {
    const text = h.dataset.customToken;
    tokens.push(`custom:${text}`);
    const sev = root.querySelector(`[data-custom-sev="${CSS.escape(text)}"]`);
    if (sev) details.push({ allergen: `custom:${text}`, severity: sev.value });
  });
  return { tokens, details };
}

// ---------------- Phase 1: the dietary form (RD-133) ----------------
const DIET_TYPES = ['regular', 'diabetic', 'low-sodium', 'renal', 'low-fat', 'heart-healthy'];
const TEXTURES = ['regular', 'mechanical soft', 'pureed'];
// Liquid thickness uses IDDSI-aligned descriptors so the Phase 2
// IDDSI mapping attaches to these exact values later; the facility
// confirms the level per resident — nothing here certifies anything.
const LIQUID_LEVELS = [['', 'Not set'], ['thin', 'Thin — IDDSI 0'], ['slightly thick', 'Slightly thick — IDDSI 1'], ['mildly thick', 'Mildly thick — IDDSI 2'], ['moderately thick', 'Moderately thick — IDDSI 3'], ['extremely thick', 'Extremely thick — IDDSI 4']];
async function openDietaryForm(residentId) {
  await ensureAllergens();
  await ensureIddsi();
  const r = await api(`/residents/${residentId}`).catch(() => null);
  if (!r) { toast('Resident not found.', 'error'); return; }
  const d = r.dietary || {};
  const sev = {}; for (const det of d.allergy_details || []) sev[det.allergen] = det.severity;
  const selected = [...(d.allergies || [])];
  selected.__sev = sev; selected.__details = d.allergy_details || [];
  const canonicalIds = new Set((state.allergens || []).map((a) => a.id));
  const legacy = (d.allergies || []).filter((a) => !canonicalIds.has(a) && !String(a).startsWith('custom:'));
  const updatedLine = d.updated_at
    ? `<p class="muted">${esc(t('last_updated'))} ${esc(fmtDateTime(d.updated_at))}${d.updated_by_name ? ` ${esc(t('by_label'))} ${esc(d.updated_by_name)}` : ''}</p>`
    : '<p class="muted">No dietary record on file yet.</p>';
  // Phase 2 (RD-149): the reviewed state, in words — and the plain
  // statement that saving this form is the review.
  const reviewedLine = d.reviewed_at
    ? `<p class="muted">${esc(t('reviewed_by'))} ${esc(d.reviewed_by_name || '')} · ${esc(fmtDateTime(d.reviewed_at))}</p>`
    : `<p><span class="badge caution">${esc(t('not_reviewed'))}</span></p>`;
  const bodyHtml = `${updatedLine}${reviewedLine}
    <h3>${esc(t('allergies_label'))}</h3>
    ${allergenChecklistHtml('df', selected, true)}
    ${legacy.length ? `<h3>${esc(t('needs_review'))}</h3>` + legacy.map((tag) => `<div class="review-tag"><strong>${esc(tag)}</strong> — ${esc(t('needs_review'))}
      <label>${esc(t('legacy_map'))} <select data-legacy-tag="${esc(tag)}">
        <option value="keep">${esc(t('legacy_keep'))}</option>
        <option value="custom">${esc(t('legacy_custom'))}</option>
        <option value="remove">${esc(t('legacy_remove'))}</option>
        ${(state.allergens || []).map((a) => `<option value="${esc(a.id)}">${esc(allergenName(a))}</option>`).join('')}
      </select></label></div>`).join('') : ''}
    <label>${esc(t('diet_type_label'))} <select id="df-diet">${DIET_TYPES.map((x) => `<option value="${x}" ${d.diet_type === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
    <label>${esc(t('texture_label'))} <select id="df-texture">${TEXTURES.map((x) => `<option value="${x}" ${d.texture === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
    <label>${esc(t('iddsi_food_label'))} <select id="df-iddsi-food">${iddsiOptions('food', d.iddsi_food_level != null ? d.iddsi_food_level : null)}</select></label>
    <label>${esc(t('liquid_label'))} <select id="df-liquid">${LIQUID_LEVELS.map(([v, label]) => `<option value="${v}" ${d.liquid_thickness === v ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
    <label>${esc(t('iddsi_drink_label'))} <select id="df-iddsi-drink">${iddsiOptions('drink', d.iddsi_drink_level != null ? d.iddsi_drink_level : null)}</select></label>
    <label>${esc(t('fluid_label'))} <input id="df-fluid" value="${esc(d.fluid_limit || '')}" placeholder="${esc(t('fluid_ph'))}"></label>
    <label>${esc(t('dislikes_label'))} <input id="df-dislikes" value="${esc(d.dislikes || '')}"></label>
    <label>${esc(t('notes_label'))} <textarea id="df-notes" rows="2">${esc(d.other_restrictions || '')}</textarea></label>
    <label style="font-weight:400"><input type="checkbox" id="df-alcohol" style="width:auto" ${d.alcohol_allowed === false ? '' : 'checked'}> ${esc(t('alcohol_label'))}</label>
    <p class="muted">${esc(t('saving_reviews'))}</p>
    <p id="df-error" class="error" role="alert"></p>`;
  const dlgPromise = openDialog({
    title: `${t('dietary_title')} — ${r.first_name} ${r.last_name}`,
    bodyHtml,
    wide: true,
    actions: [{ id: 'save', label: t('save'), cls: 'primary' }, { id: 'cancel', label: t('cancel'), cls: '' }],
    onAction: async (id, card) => {
      if (id !== 'save') return;
      const { tokens, details } = readAllergenChecklist(card);
      const keepLegacy = [];
      card.querySelectorAll('[data-legacy-tag]').forEach((selEl) => {
        const tag = selEl.dataset.legacyTag;
        if (selEl.value === 'keep') keepLegacy.push(tag);
        else if (selEl.value === 'custom') tokens.push(`custom:${tag}`);
        else if (selEl.value === 'remove') { /* dropped by the manager's hand */ }
        else tokens.push(selEl.value);
      });
      try {
        await api(`/residents/${r.id}/dietary`, {
          method: 'PUT',
          body: {
            allergies: tokens, allergy_details: details, keep_legacy: keepLegacy,
            diet_type: card.querySelector('#df-diet').value, texture: card.querySelector('#df-texture').value,
            liquid_thickness: card.querySelector('#df-liquid').value, fluid_limit: card.querySelector('#df-fluid').value,
            dislikes: card.querySelector('#df-dislikes').value, other_restrictions: card.querySelector('#df-notes').value,
            alcohol_allowed: card.querySelector('#df-alcohol').checked,
            iddsi_food_level: card.querySelector('#df-iddsi-food').value === '' ? null : Number(card.querySelector('#df-iddsi-food').value),
            iddsi_drink_level: card.querySelector('#df-iddsi-drink').value === '' ? null : Number(card.querySelector('#df-iddsi-drink').value),
          },
        });
        toast(t('saved'));
        loadManagerResidents();
      } catch (e) {
        card.querySelector('#df-error').textContent = e.message;
        return false;
      }
    },
  });
  // The custom-allergen Add button lives inside the dialog; wire it
  // now — openDialog renders synchronously, before its promise
  // settles — not after the dialog has closed.
  const card = document.querySelector('#dlg-root .dlg-card');
  if (card) wireAllergenChecklist('df', card, true);
  await dlgPromise;
}
// Phase 1 (RD-143): the photo uploader lives in a dialog titled with
// the resident's name and appears only when "Add photo" is clicked;
// the consent flow is unchanged.
async function openPhotoDialog(r) {
  await openDialog({
    title: `${t('photo_for')} ${r.first_name} ${r.last_name}`,
    bodyHtml: `<label>Photo <input type="file" id="ph-file" accept="image/*"></label>
      <label style="font-weight:400"><input type="checkbox" id="ph-consent" style="width:auto"> ${esc(t('consent_text'))}</label>
      <p id="ph-msg" class="error" role="alert"></p>`,
    actions: [{ id: 'upload', label: t('upload_photo'), cls: 'primary' }, { id: 'cancel', label: t('cancel'), cls: '' }],
    onAction: async (id, card) => {
      if (id !== 'upload') return;
      const msg = card.querySelector('#ph-msg');
      const file = card.querySelector('#ph-file').files[0];
      if (!file) { msg.textContent = t('choose_image_first'); return false; }
      if (!card.querySelector('#ph-consent').checked) { msg.textContent = t('consent_required'); return false; }
      const dataUrl = await new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.onerror = reject; fr.readAsDataURL(file); });
      try {
        await api(`/residents/${r.id}/photo`, { method: 'PUT', body: { photo_data_url: dataUrl, consent_confirmed: true } });
        toast(t('saved'));
        loadManagerResidents();
      } catch (e) { msg.textContent = e.message; return false; }
    },
  });
}

async function loadManagerResidents() {
  const rows = await api('/residents').catch(() => []);
  await ensureMenuAll();
  await ensureAllergens();
  $('mtab-residents').innerHTML = `<h2>Residents</h2>` +
    (rows.length ? '' : ResiView.emptyState('👥', 'No residents yet', 'Residents are the heart of ResiDine — every order, dietary record, and meal plan hangs off a resident profile. Add the first resident with the form below, or load the demo data from the Home tab to explore with a fictional dining room first.', '')) +
    rows.map((r) => residentCard(r, `<button class="btn small" data-profile="${r.id}">${esc(t('profile'))}</button><button class="btn small" data-diet="${r.id}">Edit dietary</button><button class="btn small" data-photo="${r.id}">${r.has_photo ? 'Replace photo' : 'Add photo'}</button>${r.has_photo ? `<button class="btn small" data-photo-remove="${r.id}">Remove photo</button>` : ''}`)).join('') +
    `<h3>Add resident</h3><div class="row"><label>First name <input id="nr-first" placeholder="First name"></label><label>Last name <input id="nr-last" placeholder="Last name"></label><label>Apartment # <input id="nr-apt" placeholder="Apartment #"></label></div>
     <div class="row"><label>Preference notes (optional) <input id="nr-pref" placeholder="Preference notes (optional)"></label><label>${esc(t('mobility_label'))} <input id="nr-mobility" placeholder="${esc(t('mobility_ph'))}"></label><label>Birth date <input id="nr-birth" type="date" aria-label="Birth date"></label></div>
     <button class="btn primary" id="nr-add">Add resident</button> <span id="nr-msg" class="muted"></span>`;
  bindProfileButtons();
  $('nr-add').addEventListener('click', async () => {
    try {
      await api('/residents', { method: 'POST', body: { first_name: $('nr-first').value, last_name: $('nr-last').value, apartment_number: $('nr-apt').value, preference_notes: $('nr-pref').value, mobility_needs: $('nr-mobility').value, birth_date: $('nr-birth').value || null } });
      loadManagerResidents();
    } catch (e) { $('nr-msg').textContent = e.message; }
  });
  document.querySelectorAll('[data-photo]').forEach((b) => b.addEventListener('click', () => {
    const r = rows.find((x) => x.id === b.dataset.photo);
    if (r) openPhotoDialog(r);
  }));
  document.querySelectorAll('[data-photo-remove]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await dlgConfirm(t('confirm_remove_photo'), { title: t('remove'), danger: true, confirmLabel: t('remove') }))) return;
    await api(`/residents/${b.dataset.photoRemove}/photo`, { method: 'PUT', body: { photo_data_url: null } });
    loadManagerResidents();
  }));
  document.querySelectorAll('[data-diet]').forEach((b) => b.addEventListener('click', () => openDietaryForm(b.dataset.diet)));
}
async function loadManagerMenu() {
  const items = await api('/menu').catch(() => []);
  await ensureAllergens();
  await ensureIddsi();
  const periods = ['breakfast', 'lunch', 'dinner'].filter((p) => items.some((i) => i.meal_period === p));
  const otherPeriods = [...new Set(items.map((i) => i.meal_period))].filter((p) => !periods.includes(p));
  const groupHtml = (p) => `<h3 class="menu-group-head">${esc(p)}</h3><div class="menu-admin-grid">` +
    items.filter((i) => i.meal_period === p).map((i) => `<div class="menu-admin-card ${i.is_86d ? 'is86' : ''}">${i.photo_data_url ? `<img class="mi-photo" src="${esc(i.photo_data_url)}" alt="" loading="lazy">` : miArt(i.category)}<div class="ma-main"><div class="ma-name">${esc(i.name)} · ${money(i.price_cents)}</div><div class="ma-meta">${esc(i.category)} · station ${esc(i.station || 'kitchen')} · ${i.plan_eligible === false ? 'not plan-eligible' : `plan ${i.plan_cost_units != null ? i.plan_cost_units : 1} unit(s)`}${i.iddsi_level != null ? ` · ${esc(iddsiLabel(['beverage', 'alcohol'].includes(String(i.category).toLowerCase()) ? 'drink' : 'food', i.iddsi_level))}` : ''}${i.allergen_tags.length ? `<br>Contains: ${esc(i.allergen_tags.join(', '))}` : ''}</div></div><span><button class="btn small" data-dish-photo="${i.id}">📷 ${i.photo_data_url ? esc(t('photo')) : esc(t('add_photo'))}</button> <button class="btn small" data-m86="${i.id}:${i.is_86d ? '0' : '1'}">${i.is_86d ? 'Un-86' : '86 it'}</button></span></div>`).join('') + '</div>';
  $('mtab-menu').innerHTML = `<h2>Menu</h2>` + (items.length ? [...periods, ...otherPeriods].map(groupHtml).join('') : ResiView.emptyState('🍽️', 'The menu is empty', 'Nothing can be ordered until dishes exist. Add the first dish with the form below — name, meal, category, allergen tags, and price — and it appears on order entry, the kitchen screen, and the family menu right away.', '')) +
    `<h3>Add menu item</h3><div class="row"><label>Name <input id="nm-name" placeholder="Name"></label><label>Meal period <select id="nm-period"><option>breakfast</option><option>lunch</option><option>dinner</option></select></label><label>Category <select id="nm-cat"><option>entrée</option><option>starter</option><option>side</option><option>beverage</option><option>alcohol</option><option>dessert</option></select></label></div>
     <h4>${esc(t('allergies_label'))}</h4>
     <div id="nm-checklist">${allergenChecklistHtml('nm', [], false)}</div>
     <div class="row"><label>Nutrition flags <input id="nm-flags" placeholder="Nutrition flags: high-sugar, high-sodium…"></label><label>Texture <select id="nm-texture"><option>regular</option><option>mechanical soft</option><option>pureed</option></select></label><label>${esc(t('iddsi_dish_label'))} <select id="nm-iddsi">${iddsiDishOptions(null)}</select></label></div>
     <div class="row"><label>${esc(t('price_dollars'))} <input id="nm-price" type="number" min="0" step="0.01" placeholder="8.50"></label><label>Plan cost (units) <input id="nm-plancost" type="number" min="0" step="1" placeholder="Plan cost (units, e.g. 1)"></label><label>Station <select id="nm-station"><option>kitchen</option><option>grill</option><option>salad</option><option>bar</option><option>dessert</option></select></label></div>
     <div class="row"><label>Calories (facility-entered) <input id="nm-cal" type="number" min="0" placeholder="Calories (facility-entered)"></label><label>Sodium mg (facility-entered) <input id="nm-sodium" type="number" min="0" placeholder="Sodium mg (facility-entered)"></label><label>Sugar g (facility-entered) <input id="nm-sugar" type="number" min="0" placeholder="Sugar g (facility-entered)"></label><label>Protein g (facility-entered) <input id="nm-protein" type="number" min="0" placeholder="Protein g (facility-entered)"></label></div>
     <label style="font-weight:400"><input type="checkbox" id="nm-eligible" style="width:auto" checked> Eligible under meal plans</label>
     <button class="btn primary" id="nm-add">Add item</button> <span id="nm-msg" class="muted"></span>`;
  wireAllergenChecklist('nm', $('mtab-menu'), false);
  $('nm-add').addEventListener('click', async () => {
    try {
      const nutrition = {};
      if ($('nm-cal').value) nutrition.calories = Number($('nm-cal').value);
      if ($('nm-sodium').value) nutrition.sodium_mg = Number($('nm-sodium').value);
      if ($('nm-sugar').value) nutrition.sugar_g = Number($('nm-sugar').value);
      if ($('nm-protein').value) nutrition.protein_g = Number($('nm-protein').value);
      // Phase 1 (RD-141): the form takes dollars; storage stays cents.
      await api('/menu', { method: 'POST', body: { name: $('nm-name').value, meal_period: $('nm-period').value, category: $('nm-cat').value, allergen_tags: readAllergenChecklist($('mtab-menu')).tokens, nutrition_flags: $('nm-flags').value.split(',').map((s) => s.trim()).filter(Boolean), texture: $('nm-texture').value, iddsi_level: $('nm-iddsi').value === '' ? null : Number($('nm-iddsi').value), price_cents: ResiView.dollarsToCents($('nm-price').value), plan_cost_units: $('nm-plancost').value === '' ? 1 : Number($('nm-plancost').value), station: $('nm-station').value, nutrition, plan_eligible: $('nm-eligible').checked } });
      loadManagerMenu();
    } catch (e) { $('nm-msg').textContent = e.message; }
  });
  document.querySelectorAll('[data-m86]').forEach((b) => b.addEventListener('click', async () => {
    const [id, val] = b.dataset.m86.split(':');
    await api(`/menu/${id}`, { method: 'PATCH', body: { is_86d: val === '1' } });
    loadManagerMenu();
  }));
  document.querySelectorAll('[data-dish-photo]').forEach((b) => b.addEventListener('click', () => {
    const item = items.find((i) => i.id === b.dataset.dishPhoto);
    if (item) openDishPhotoDialog(item);
  }));
}
// Phase 3 (RD-157): dish photo upload — the resident-photo pattern
// (choose, preview, explicit upload) against the dish-photo route.
// Dishes are not people, so there is no consent step here.
async function openDishPhotoDialog(item) {
  const actions = [{ id: 'cancel', label: t('cancel'), cls: '' }];
  if (item.photo_data_url) actions.push({ id: 'remove', label: t('remove_photo'), cls: 'danger' });
  actions.push({ id: 'upload', label: t('upload_photo'), cls: 'primary' });
  const choice = await openDialog({
    title: `${t('dish_photo_for')}: ${item.name}`,
    bodyHtml: `${item.photo_data_url ? `<img class="photo-preview" src="${esc(item.photo_data_url)}" alt="">` : ''}
      <label>${esc(t('add_photo'))} <input type="file" id="dish-photo-file" accept="image/png,image/jpeg,image/webp"></label>
      <img id="dish-photo-preview" class="photo-preview" alt="" hidden><p class="error" id="dish-photo-error" role="alert"></p>`,
    actions,
    onAction: async (id, root) => {
      if (id === 'remove') {
        await api(`/menu/${item.id}/photo`, { method: 'PUT', body: { photo_data_url: null } });
        state.menuAll = null;
        loadManagerMenu();
        return true;
      }
      if (id !== 'upload') return true;
      const file = root.querySelector('#dish-photo-file').files[0];
      if (!file) { root.querySelector('#dish-photo-error').textContent = t('choose_photo_first'); return false; }
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      try {
        await api(`/menu/${item.id}/photo`, { method: 'PUT', body: { photo_data_url: dataUrl } });
      } catch (e) {
        root.querySelector('#dish-photo-error').textContent = e.message;
        return false;
      }
      state.menuAll = null;
      loadManagerMenu();
      return true;
    },
  });
  // Live preview for the chosen file (the dialog DOM exists by the
  // time openDialog returns its promise).
  const fileInput = document.querySelector('#dish-photo-file');
  if (fileInput) fileInput.addEventListener('change', () => {
    const f = fileInput.files[0];
    const img = document.querySelector('#dish-photo-preview');
    if (!f || !img) return;
    const reader = new FileReader();
    reader.onload = () => { img.src = reader.result; img.hidden = false; };
    reader.readAsDataURL(f);
  });
  await choice;
}
async function loadManagerStaff() {
  const staff = await api('/staff').catch(() => []);
  const shifts = await api('/shifts').catch(() => []);
  const locked = await api('/staff/locked').catch(() => []);
  // Wave 15: the owner row shows no credential controls at all (the
  // API refuses them anyway) — the owner's password, email, and 2FA
  // change only in the owner's own My Account. Other rows show a
  // 2FA badge and, when 2FA is on, the manager's rescue button.
  const staffRow = (s) => {
    const badges = `${s.active ? '' : '· <span class="badge allergy">inactive</span>'}${s.is_owner ? ' · <span class="badge ok">Owner — protected</span>' : ''}${s.totp_enabled ? ' · <span class="badge ok">2FA on</span>' : ''}`;
    const head = `<div><strong>${esc(s.full_name)}</strong> · ${esc(s.login_name)} · ${esc(s.role)} ${badges}<br><span class="muted">Reset email: ${s.email ? esc(s.email) : 'none on file — password reset by email is unavailable for this account'}</span></div>`;
    if (s.is_owner) {
      return `<div class="result-row">${head}<span class="muted">The owner account's password, email, and two-factor settings can only be changed by the owner, in My Account.</span></div>`;
    }
    const totpBtn = s.totp_enabled ? `<button class="btn small" data-totp-reset="${s.id}">Reset 2FA</button>` : '';
    return `<div class="result-row">${head}<input type="password" placeholder="New password" data-pw-input="${s.id}" autocomplete="new-password"><button class="btn small" data-set-pw="${s.id}">Set password</button><input type="email" placeholder="Email for password resets" data-email-input="${s.id}" value="${s.email ? esc(s.email) : ''}" autocomplete="email"><button class="btn small" data-set-email="${s.id}">Set email</button>${totpBtn}<button class="btn small" data-toggle-staff="${s.id}:${s.active ? '0' : '1'}">${s.active ? 'Deactivate' : 'Reactivate'}</button><span class="muted" data-pw-msg="${s.id}"></span></div>`;
  };
  $('mtab-staff').innerHTML = `<h2>Staff accounts</h2>` +
    staff.map(staffRow).join('') +
    `<h3>Locked accounts</h3>` +
    (locked.length
      ? locked.map((s) => `<div class="result-row"><div><strong>${esc(s.full_name)}</strong> · ${esc(s.login_name)} · ${esc(s.role)}<br><span class="muted">${s.failed_attempts} wrong passwords in a row · locked until ${esc(new Date(s.locked_until).toLocaleString())}</span></div><button class="btn small" data-unlock="${s.id}">Unlock</button><span class="muted" data-unlock-msg="${s.id}"></span></div>`).join('')
      : '<p class="muted">No accounts are locked right now. An account locks after too many wrong passwords in a row; unlocking clears the lock and does not change the password.</p>') +
    `<h3>Demo visitor login</h3>
     <p class="muted">One read-only login that is safe to share in public — for example in a LinkedIn post — so visitors can explore ResiDine with the demo data loaded. A demo visitor can look at the dining room, menu, residents, kitchen, and reports, but cannot change anything, and never sees staff accounts or settings. <strong>Share this login — never your own manager login.</strong></p>
     <button class="btn" id="demo-acct-btn">Create / reset the demo login</button> <span id="demo-acct-msg" class="muted"></span>` +
    `<h3>Create account</h3><div class="row"><label>Full name <input id="ns-name" placeholder="Full name"></label><label>Login name <input id="ns-login" placeholder="Login name"></label><label>Email (for password resets) <input id="ns-email" type="email" placeholder="Email (for password resets)"></label><label>Password <input id="ns-pass" type="password" placeholder="Password"></label><label>Role <select id="ns-role"><option>server</option><option>kitchen</option><option>manager</option></select></label></div>
     <button class="btn primary" id="ns-add">Create account</button> <span id="ns-msg" class="muted"></span>
     <h3>Today's roster</h3>` +
    (shifts.length ? shifts.map((s) => `<div class="seat-chip"><span>${esc(s.meal_period)} — ${esc(s.staff_name || '')} (${esc(s.role_on_shift)})</span></div>`).join('') : '<p class="muted">No roster entries for today yet.</p>') +
    `<div class="row"><label>Staff member <select id="sh-staff">${staff.filter((s) => s.active).map((s) => `<option value="${s.id}">${esc(s.full_name)}</option>`).join('')}</select></label><label>Meal period <select id="sh-period"><option>breakfast</option><option>lunch</option><option>dinner</option></select></label><button class="btn" id="sh-add">Add to today's roster</button></div>`;
  $('ns-add').addEventListener('click', async () => {
    try {
      await api('/staff', { method: 'POST', body: { full_name: $('ns-name').value, login_name: $('ns-login').value, email: $('ns-email').value.trim() || undefined, password: $('ns-pass').value, role: $('ns-role').value } });
      loadManagerStaff();
    } catch (e) { $('ns-msg').textContent = e.message; }
  });
  $('sh-add').addEventListener('click', async () => {
    await api('/shifts', { method: 'POST', body: { service_date: new Date().toISOString().slice(0, 10), meal_period: $('sh-period').value, staff_id: $('sh-staff').value, role_on_shift: 'server' } });
    loadManagerStaff();
  });
  document.querySelectorAll('[data-toggle-staff]').forEach((b) => b.addEventListener('click', async () => {
    const [id, val] = b.dataset.toggleStaff.split(':');
    await api(`/staff/${id}`, { method: 'PATCH', body: { active: val === '1' } });
    loadManagerStaff();
  }));
  document.querySelectorAll('[data-set-pw]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.setPw;
    const input = document.querySelector(`[data-pw-input="${id}"]`);
    const msg = document.querySelector(`[data-pw-msg="${id}"]`);
    const pw = input ? input.value : '';
    if (!pw) { if (msg) msg.textContent = 'Type a new password first, then press Set password.'; return; }
    const acct = staff.find((s) => s.id === id);
    try {
      await api(`/staff/${id}`, { method: 'PATCH', body: { password: pw } });
      input.value = '';
      // No list reload here: the confirmation message must stay visible.
      if (msg) msg.textContent = `Password updated for ${acct ? acct.full_name : 'this account'}.`;
    } catch (e) { if (msg) msg.textContent = e.message; }
  }));
  document.querySelectorAll('[data-set-email]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.setEmail;
    const input = document.querySelector(`[data-email-input="${id}"]`);
    const msg = document.querySelector(`[data-pw-msg="${id}"]`);
    const acct = staff.find((s) => s.id === id);
    try {
      await api(`/staff/${id}`, { method: 'PATCH', body: { email: input ? input.value.trim() : '' } });
      if (msg) msg.textContent = `Email updated for ${acct ? acct.full_name : 'this account'}.`;
    } catch (e) { if (msg) msg.textContent = e.message; }
  }));
  // Wave 15: unlock a locked account (clears the lock, not the password).
  document.querySelectorAll('[data-unlock]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.unlock;
    const msg = document.querySelector(`[data-unlock-msg="${id}"]`);
    try {
      await api(`/staff/${id}/unlock`, { method: 'POST' });
      loadManagerStaff();
    } catch (e) { if (msg) msg.textContent = e.message; }
  }));
  // Wave 15: the manager's 2FA rescue — clears a staff member's
  // two-factor sign-in so a lost phone is not a lost account.
  document.querySelectorAll('[data-totp-reset]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.totpReset;
    const msg = document.querySelector(`[data-pw-msg="${id}"]`);
    const acct = staff.find((s) => s.id === id);
    try {
      await api(`/staff/${id}/totp-reset`, { method: 'POST' });
      if (msg) msg.textContent = `Two-factor sign-in reset for ${acct ? acct.full_name : 'this account'} — they sign in with their password and can set 2FA up again in My Account.`;
    } catch (e) { if (msg) msg.textContent = e.message; }
  }));
  // Wave 15: create/reset the single public demo visitor login. The
  // password comes back in this response only, because the manager
  // needs it to share — it belongs to a read-only account.
  $('demo-acct-btn').addEventListener('click', async () => {
    const msg = $('demo-acct-msg');
    try {
      const r = await api('/staff/demo-account', { method: 'POST', body: {} });
      // No list reload here (same rule as Set password): the reload
      // would wipe the very password the manager needs to copy.
      msg.innerHTML = `Demo login ready — login name <strong>demo</strong> · password <strong>${esc(r.password)}</strong>. Post these two publicly so visitors can look around; they cannot change anything.`;
    } catch (e) { msg.textContent = e.message; }
  });
}
async function loadReports() {
  const period = 'dinner';
  const rep = await api(`/reports/summary?meal_period=${period}`).catch(() => null);
  if (!rep) { $('mtab-reports').innerHTML = '<h2>Reports</h2><p class="muted">Reports unavailable.</p>'; return; }
  const kv = (obj) => Object.entries(obj || {}).map(([k, v]) => `${esc(k)}: ${v}`).join('\n') || '—';
  $('mtab-reports').innerHTML = `<h2>Reports — ${esc(rep.date)}</h2>
    ${rep.total_orders === 0 ? ResiView.emptyState('📊', 'No orders to report yet today', 'Reports are computed from real orders, checks, and plan charges. As soon as the first order is sent today, this page fills in — orders by meal and server, the override log, and the missed-meal check.', '') : ''}
    <p><strong>Total orders:</strong> ${rep.total_orders} · <strong>Average send-to-ready:</strong> ${rep.avg_send_to_ready_minutes != null ? `${rep.avg_send_to_ready_minutes} min` : '—'}</p>
    <h3>Orders by meal period</h3><p class="kv">${kv(rep.by_meal_period)}</p>
    <h3>Orders by server</h3><p class="kv">${kv(rep.by_server)}</p>
    <h3>Items by resident</h3><p class="kv">${kv(rep.by_resident)}</p>
    <h3>Dietary override log</h3><p class="kv">${rep.dietary_overrides.length ? rep.dietary_overrides.map((o) => `${esc(o.at)} — ${esc(o.detail)}`).join('\n') : 'No overrides today.'}</p>
    <div id="override-log-box"><p class="muted">${esc(t('loading'))}</p></div>
    <h3>⚠ ${esc(t('missed_heading'))} — dinner</h3><p class="kv">${rep.missed_meal_check && !rep.missed_meal_check.cutoff_passed
      ? `${esc(t('missed_notyet'))} (${esc(rep.missed_meal_check.cutoff)} · ${esc(rep.missed_meal_check.timezone)})`
      : (rep.missed_meals && rep.missed_meals.length ? rep.missed_meals.map((m) => `${esc(m.name)} (Apt ${esc(m.apartment_number)}) — no dinner order yet; please check on them.`).join('\n') : 'Every resident has a dinner order.')}</p>
    <h3>Billing / accounting export</h3>
    <p><a class="btn" href="/api/reports/export.csv" download>⬇ Download today's charges (CSV)</a></p>
    <div id="integrations-box"><p class="muted">Loading integration status…</p></div>
    <div id="prod-box"></div>
    <div id="feedback-box"></div>
    <div id="stmt-box"></div>`;
  api('/integrations').then((data) => {
    $('integrations-box').innerHTML = '<h3>Integrations</h3>' + data.integrations.map((i) =>
      `<div class="result-row"><div><strong>${esc(i.name)}</strong> — ${i.status === 'available' ? '<span class="badge">Available</span>' : '<span class="badge allergy">Not connected</span>'}<br><span class="muted">${esc(i.detail)}</span></div></div>`).join('');
  }).catch(() => { $('integrations-box').innerHTML = ''; });
  loadOverrideLog();
  loadProductionSheet();
  loadFeedbackReport();
  loadStatements();
}

// Wave 9: kitchen production sheet — counts by item and station for a
// date + meal, from approved/released pre-orders plus the day's sent
// orders. The sources are printed on the sheet; nothing is forecast.
async function loadProductionSheet() {
  const box = $('prod-box');
  if (!box) return;
  if (!feat('kitchen_production_sheet')) { box.innerHTML = ''; return; }
  const today = new Date().toISOString().slice(0, 10);
  box.innerHTML = `<h3>Kitchen production sheet</h3>
    <p class="muted">How many of each dish the kitchen should produce for one meal — counted from approved pre-orders plus orders already sent that day. Sources are named on the sheet itself.</p>
    <div class="row"><label>Date <input id="prod-date" type="date" value="${today}"></label><label>Meal <select id="prod-period"><option>breakfast</option><option>lunch</option><option selected>dinner</option></select></label><button class="btn" id="prod-load">Build sheet</button><button class="btn" id="prod-print" disabled>${icon('print')} Print sheet</button></div>
    <div id="prod-out"><p class="muted">Choose a date and meal, then build the sheet.</p></div>`;
  let lastData = null;
  $('prod-load').addEventListener('click', async () => {
    const out = $('prod-out');
    out.innerHTML = skeletonRows(3);
    try {
      lastData = await api(`/reports/production?date=${encodeURIComponent($('prod-date').value)}&meal_period=${encodeURIComponent($('prod-period').value)}`);
      $('prod-print').disabled = false;
      const stations = [...new Set(lastData.rows.map((r) => r.station))];
      out.innerHTML = `<p class="muted">Sources — pre-orders: ${esc(lastData.sources.preorders)} (${lastData.preorder_count}). Orders: ${esc(lastData.sources.orders)} (${lastData.order_count}).</p>` +
        (lastData.rows.length ? stations.map((st) => `<h4>Station: ${esc(st)}</h4><table class="grid"><tr><th>Dish</th><th>Pre-orders</th><th>Sent orders</th><th>Total to produce</th></tr>` +
          lastData.rows.filter((r) => r.station === st).map((r) => `<tr><td>${esc(r.name)}</td><td>${r.preorder_qty}</td><td>${r.order_qty}</td><td><strong>${r.total_qty}</strong></td></tr>`).join('') + '</table>').join('') +
          `<p><strong>Totals:</strong> ${lastData.totals.preorder_qty} from pre-orders · ${lastData.totals.order_qty} from sent orders · <strong>${lastData.totals.total_qty} to produce</strong></p>`
          : ResiView.emptyState('🍳', 'Nothing to produce for this meal yet', 'No approved pre-orders and no sent orders match this date and meal. The sheet fills in as pre-orders are approved and servers send orders.', ''));
    } catch (e) { out.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
  });
  $('prod-print').addEventListener('click', () => {
    if (!lastData) return;
    const w = window.open('', '_blank', 'width=760,height=900');
    if (!w) { toast(t('popup_blocked'), 'error'); return; }
    const stations = [...new Set(lastData.rows.map((r) => r.station))];
    const css = `@page{margin:12mm}body{font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#000;margin:0}h1{font-size:22px;margin:0 0 2px}h2{font-size:14px;text-transform:uppercase;letter-spacing:.1em;border-bottom:2px solid #000;padding-bottom:2px;margin:16px 0 4px}.meta{font-size:13px;margin:0 0 10px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #bbb;padding:5px 6px;text-align:left}td.n,th.n{text-align:right}.foot{margin-top:14px;font-size:12px}`;
    const sections = stations.map((st) => `<h2>Station — ${esc(st)}</h2><table><tr><th>Dish</th><th class="n">Pre-orders</th><th class="n">Sent orders</th><th class="n">Total</th></tr>` +
      lastData.rows.filter((r) => r.station === st).map((r) => `<tr><td>${esc(r.name)}</td><td class="n">${r.preorder_qty}</td><td class="n">${r.order_qty}</td><td class="n"><strong>${r.total_qty}</strong></td></tr>`).join('') + '</table>').join('');
    w.document.write(`<!DOCTYPE html><html><head><title>Production sheet — ${esc(lastData.meal_period)} ${esc(lastData.date)}</title><style>${css}</style></head><body><h1>Production sheet — ${esc(lastData.meal_period)}, ${esc(lastData.date)}</h1><p class="meta">Pre-orders counted: ${esc(lastData.sources.preorders)} (${lastData.preorder_count}). Orders counted: ${esc(lastData.sources.orders)} (${lastData.order_count}).</p>${sections}<p><strong>Total to produce: ${lastData.totals.total_qty}</strong> (${lastData.totals.preorder_qty} pre-order + ${lastData.totals.order_qty} sent orders)</p><p class="foot">Printed from ResiDine. Counts reflect the moment this sheet was built; the kitchen display remains the live record.</p><script>window.onload=()=>window.print()<\/script></body></html>`);
    w.document.close();
  });
}

// Phase 2 (RD-151): the PERMANENT override log in Reports —
// manager-only on the server; if the read is refused (e.g. a demo
// session somehow lands here), the section simply does not render.
async function loadOverrideLog() {
  const box = $('override-log-box');
  if (!box) return;
  const rows = await api('/reports/overrides').catch(() => null);
  if (!rows) { box.innerHTML = ''; return; }
  box.innerHTML = `<h3>${esc(t('override_log_title'))}</h3><p class="muted">${esc(t('override_log_note'))}</p>` +
    (rows.length
      ? `<table class="grid"><tr><th>${esc(t('col_when'))}</th><th>${esc(t('col_who'))}</th><th>${esc(t('col_asked'))}</th><th>${esc(t('col_resident'))}</th><th>${esc(t('col_dish'))}</th><th>${esc(t('col_reason'))}</th></tr>` +
        rows.map((r) => `<tr><td>${esc(fmtDateTime(r.created_at))}</td><td>${esc(r.override_by_name || '')}</td><td>${esc(r.requested_by_name || '')}</td><td>${esc(r.resident_name || '')}</td><td>${esc(r.item_name || '')}</td><td>${esc(r.reason || '')}</td></tr>`).join('') + '</table>'
      : `<p class="muted">${esc(t('no_overrides'))}</p>`);
}

// Wave 9: resident feedback report — averages and recent comments by
// meal period, from ratings residents left on completed orders.
async function loadFeedbackReport() {
  const box = $('feedback-box');
  if (!box) return;
  if (!feat('resident_feedback')) { box.innerHTML = ''; return; }
  const data = await api('/reports/feedback').catch(() => null);
  if (!data) { box.innerHTML = ''; return; }
  const stars = (avg) => avg == null ? '—' : `${'★'.repeat(Math.round(avg))}${'☆'.repeat(5 - Math.round(avg))} ${avg}/5`;
  box.innerHTML = `<h3>Resident meal feedback</h3>
    ${data.overall.count ? `<p><strong>Overall:</strong> ${stars(data.overall.average)} from ${data.overall.count} rating(s)</p>
    <p class="kv">${['breakfast', 'lunch', 'dinner'].map((p) => `${p}: ${data.by_period[p].count ? `${data.by_period[p].average}/5 (${data.by_period[p].count})` : 'no ratings yet'}`).join('\n')}</p>
    <h4>Recent comments</h4>
    ${data.recent.filter((r) => r.comment).length ? data.recent.filter((r) => r.comment).map((r) => `<div class="result-row"><div>${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)} — “${esc(r.comment)}”<br><span class="muted">${esc(r.resident_name || 'Guest')} ${r.apartment_number ? `(Apt ${esc(r.apartment_number)})` : ''} · ${esc(r.meal_period || '')} · ${esc(new Date(r.created_at).toLocaleString())}</span></div></div>`).join('') : '<p class="muted">Ratings so far have no written comments.</p>'}`
    : ResiView.emptyState('😊', 'No meal feedback yet', 'After an order is served or delivered, the resident can leave a one-tap rating on the kiosk or in-room screen (and on the server\'s order card). Averages and comments will appear here.', '')}`;
}

// Wave 9: month-end resident statements — per-resident totals from
// settled checks and the meal-plan ledger for one month, printable
// per resident and exportable as CSV.
async function loadStatements() {
  const box = $('stmt-box');
  if (!box) return;
  if (!feat('monthly_statements')) { box.innerHTML = ''; return; }
  const month = new Date().toISOString().slice(0, 7);
  box.innerHTML = `<h3>Month-end resident statements</h3>
    <p class="muted">What each resident's dining actually came to for a month — settled checks and meal-plan ledger rows only. A resident with no activity shows honest zeros.</p>
    <div class="row"><label>Month <input id="stmt-month" type="month" value="${month}"></label><button class="btn" id="stmt-load">Build statements</button><a class="btn" id="stmt-csv" href="#" download>⬇ Statements CSV</a></div>
    <div id="stmt-out"><p class="muted">Choose a month, then build the statements.</p></div>`;
  const syncCsv = () => { $('stmt-csv').href = `/api/reports/statements.csv?month=${encodeURIComponent($('stmt-month').value)}`; };
  syncCsv();
  $('stmt-month').addEventListener('change', syncCsv);
  $('stmt-load').addEventListener('click', async () => {
    const out = $('stmt-out');
    const m = $('stmt-month').value;
    out.innerHTML = skeletonRows(3);
    try {
      const data = await api(`/reports/statements?month=${encodeURIComponent(m)}`);
      out.innerHTML = data.residents.length ? `<table class="grid"><tr><th>Resident</th><th>Plan</th><th>Settled</th><th>Plan charges</th><th>Overages</th><th>Adjustments</th><th>Refunds</th><th></th></tr>` +
        data.residents.map((r) => `<tr><td>${esc(r.name)} <span class="muted">(Apt ${esc(r.apartment_number)})</span></td><td>${esc(r.plan_name || '—')}${r.balance_display ? `<br><span class="muted">Balance ${esc(r.balance_display)}</span>` : ''}</td><td>${money(r.settled_cents)} (${r.settled_count})</td><td>${r.charges_units}</td><td>${r.overage_units}</td><td>${r.adjustments_units}</td><td>${r.refunds_units}</td><td><button class="btn small" data-stmt-print="${r.resident_id}">Print</button></td></tr>`).join('') +
        `</table><p><strong>All residents:</strong> ${money(data.totals.settled_cents)} settled across ${data.totals.settled_count} check(s) · ${data.totals.charges_units} plan charge unit(s) · ${data.totals.overage_units} overage unit(s).</p>`
        : ResiView.emptyState('🧾', `No dining activity in ${esc(m)}`, 'No settled checks and no meal-plan ledger rows fall in this month. Statements appear here as soon as a check is settled or a plan is charged.', '');
      out.querySelectorAll('[data-stmt-print]').forEach((b) => b.addEventListener('click', () => printStatement(b.dataset.stmtPrint, m)));
    } catch (e) { out.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
  });
}
async function printStatement(residentId, month) {
  let st;
  try { st = await api(`/reports/statements/${residentId}?month=${encodeURIComponent(month)}`); }
  catch (e) { toast(e.message, 'error'); return; }
  const w = window.open('', '_blank', 'width=760,height=900');
  if (!w) { toast(t('popup_blocked'), 'error'); return; }
  const css = `@page{margin:14mm}body{font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#000;margin:0}h1{font-size:22px;margin:0 0 2px}h2{font-size:14px;text-transform:uppercase;letter-spacing:.1em;border-bottom:2px solid #000;padding-bottom:2px;margin:16px 0 4px}.meta{font-size:13px;margin:0 0 10px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #bbb;padding:5px 6px;text-align:left}td.n,th.n{text-align:right}.foot{margin-top:14px;font-size:12px}`;
  const checkRows = st.checks.length ? st.checks.map((c) => `<tr><td>${esc(new Date(c.settled_at).toLocaleDateString())}</td><td>${esc(c.label || c.check_key)}</td><td>${esc(c.method || '')}</td><td class="n">${money(c.amount_cents)}</td></tr>`).join('') : '<tr><td colspan="4">No settled checks this month.</td></tr>';
  const txnRows = st.transactions.length ? st.transactions.map((t) => `<tr><td>${esc(new Date(t.created_at).toLocaleDateString())}</td><td>${esc(t.kind)}</td><td>${esc(t.note || '')}</td><td class="n">${t.amount_units}</td></tr>`).join('') : '<tr><td colspan="4">No meal-plan activity this month.</td></tr>';
  w.document.write(`<!DOCTYPE html><html><head><title>Statement — ${esc(st.resident.name)} — ${esc(month)}</title><style>${css}</style></head><body><h1>Dining statement — ${esc(month)}</h1><p class="meta">${esc(st.resident.name)} · Apartment ${esc(st.resident.apartment_number)}${st.plan ? ` · Meal plan: ${esc(st.plan.name)} (${esc(st.plan.plan_type)})` : ' · No meal plan'}${st.account ? ` · Current balance: ${esc(st.account.balance_display)}` : ''}</p><h2>Settled checks — total ${money(st.totals.settled_cents)}</h2><table><tr><th>Date</th><th>Check</th><th>Paid by</th><th class="n">Amount</th></tr>${checkRows}</table><h2>Meal-plan activity</h2><table><tr><th>Date</th><th>Kind</th><th>Note</th><th class="n">Units</th></tr>${txnRows}</table><p>Charges ${st.totals.charges_units} · Overages ${st.totals.overage_units} · Adjustments ${st.totals.adjustments_units} · Refunds ${st.totals.refunds_units} · Resets ${st.totals.resets_units}</p><p class="foot">Statement generated from ResiDine dining records for ${esc(month)}. Amounts reflect settled checks and meal-plan ledger entries only.</p><script>window.onload=()=>window.print()<\/script></body></html>`);
  w.document.close();
}
// ---------------- Phase 1: Settings additions (RD-130/134/138/140) --
const TIMEZONES = ['UTC', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'America/Toronto', 'America/Vancouver', 'America/Mexico_City', 'America/Bogota', 'America/Lima', 'America/Santiago', 'America/Sao_Paulo', 'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Madrid', 'Africa/Lagos', 'Africa/Johannesburg', 'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Dhaka', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Hong_Kong', 'Asia/Shanghai', 'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Auckland'];
const TABLE_VENUES = ['dining_room', 'bistro', 'cafe', 'in_room'];
const TABLE_SHAPES = ['rectangle', 'round', 'square', 'booth'];
async function loadTablesManager() {
  const box = $('set-tables');
  if (!box) return;
  const tables = await api('/tables').catch(() => []);
  box.innerHTML = tables.length ? tables.map((tb) => `<div class="table-row"><div class="t-main"><strong>${esc(tb.label)}</strong> · ${tb.seats_max} ${esc(t('seats_label'))} · ${esc(tb.venue || 'dining_room')} · ${esc(tb.shape || 'rectangle')}${tb.pos_x != null && tb.pos_y != null ? ` · (${tb.pos_x}, ${tb.pos_y})` : ''}</div>
    <button class="btn small" data-table-edit="${tb.id}">${esc(t('edit_table'))}</button>
    <button class="btn small danger" data-table-del="${tb.id}">${esc(t('delete_table'))}</button></div>`).join('')
    : '<p class="muted">No tables yet. Add the first table below.</p>';
  box.querySelectorAll('[data-table-edit]').forEach((b) => b.addEventListener('click', () => {
    const tb = tables.find((x) => x.id === b.dataset.tableEdit);
    if (tb) openTableForm(tb);
  }));
  box.querySelectorAll('[data-table-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await dlgConfirm(t('confirm_delete_table'), { title: t('delete_table'), danger: true, confirmLabel: t('delete_table') }))) return;
    try {
      await api(`/tables/${b.dataset.tableDel}`, { method: 'DELETE' });
      toast(t('table_deleted'));
      loadTablesManager();
      loadTables();
    } catch (e) { toast(e.message, 'error'); }
  }));
}
async function openTableForm(existing) {
  const tb = existing || {};
  const bodyHtml = `
    <label>${esc(t('table_label'))} <input id="tf-label" value="${esc(tb.label || '')}"></label>
    <label>${esc(t('seats_label'))} <input id="tf-seats" type="number" min="1" step="1" value="${tb.seats_max || 4}"></label>
    <label>${esc(t('venue_label'))} <select id="tf-venue">${TABLE_VENUES.map((v) => `<option value="${v}" ${tb.venue === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label>${esc(t('shape_label'))} <select id="tf-shape">${TABLE_SHAPES.map((v) => `<option value="${v}" ${tb.shape === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <div class="row"><label>${esc(t('pos_x'))} <input id="tf-x" type="number" step="1" value="${tb.pos_x != null ? tb.pos_x : ''}"></label><label>${esc(t('pos_y'))} <input id="tf-y" type="number" step="1" value="${tb.pos_y != null ? tb.pos_y : ''}"></label></div>
    <p id="tf-error" class="error" role="alert"></p>`;
  await openDialog({
    title: existing ? t('edit_table') : t('add_table'),
    bodyHtml,
    actions: [{ id: 'save', label: t('save'), cls: 'primary' }, { id: 'cancel', label: t('cancel'), cls: '' }],
    onAction: async (id, card) => {
      if (id !== 'save') return;
      const body = {
        label: card.querySelector('#tf-label').value.trim(),
        seats_max: Number(card.querySelector('#tf-seats').value) || 0,
        venue: card.querySelector('#tf-venue').value,
        shape: card.querySelector('#tf-shape').value,
        pos_x: card.querySelector('#tf-x').value === '' ? null : Number(card.querySelector('#tf-x').value),
        pos_y: card.querySelector('#tf-y').value === '' ? null : Number(card.querySelector('#tf-y').value),
      };
      try {
        if (existing) await api(`/tables/${existing.id}`, { method: 'PATCH', body });
        else await api('/tables', { method: 'POST', body });
        toast(t('table_saved'));
        loadTablesManager();
        loadTables();
      } catch (e) {
        card.querySelector('#tf-error').textContent = e.message;
        return false;
      }
    },
  });
}
async function loadAllergenReview() {
  const box = $('set-allergen-review');
  if (!box) return;
  const data = await api('/allergens/review').catch(() => null);
  if (!data) { box.innerHTML = ''; return; }
  if (!data.needs_review.length) {
    box.innerHTML = `<h3>${esc(t('allergen_review_title'))}</h3><p class="muted">${esc(t('allergen_review_none'))}</p>`;
    return;
  }
  box.innerHTML = `<h3>${esc(t('allergen_review_title'))}</h3><p class="muted">${esc(t('allergen_review_body'))}</p>` +
    data.needs_review.map((row) => `<div class="review-tag"><strong>${esc(row.tag)}</strong><br><span class="muted">${[...row.residents.map((r) => `Resident: ${esc(r.name)}`), ...row.menu_items.map((i) => `Dish: ${esc(i.name)}`)].join(' · ')}</span></div>`).join('');
}

async function loadSettingsTab() {
  const s = await api('/settings');
  state.settings = s;
  const attempts = s.login_attempts || 5;
  const options = [3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<option value="${n}" ${n === attempts ? 'selected' : ''}>${n} attempts</option>`).join('');
  const mh = s.meal_hours || {};
  const mealHoursHtml = ['breakfast', 'lunch', 'dinner'].map((p) => `<div class="row"><strong style="min-width:90px;text-transform:capitalize">${p}</strong><label>${esc(t('meal_start'))} <input type="time" id="mh-${p}-start" value="${esc((mh[p] || {}).start || '')}"></label><label>${esc(t('meal_cutoff'))} <input type="time" id="mh-${p}-cutoff" value="${esc((mh[p] || {}).cutoff || '')}"></label></div>`).join('');
  const tzOptions = [...new Set([s.timezone || 'UTC', ...TIMEZONES])].map((z) => `<option value="${esc(z)}" ${z === s.timezone ? 'selected' : ''}>${esc(z)}</option>`).join('');
  $('mtab-settings').innerHTML = `<h2>Facility settings</h2>
    <p><strong>${esc(s.facility_name || '')}</strong></p>
    <label><input type="checkbox" id="set-alcohol" style="width:auto" ${s.alcohol_enabled ? 'checked' : ''}> Alcohol service enabled (facility policy)</label>
    <h3>Sign-in lockout</h3>
    <p class="muted">How many wrong passwords in a row lock a staff account, so staff are not sent back to a manager over a simple typo. A locked account stays locked for ${s.lockout_minutes || 15} minutes, or until a manager resets its password under Staff &amp; roster. Changes take effect immediately.</p>
    <label>Failed sign-in attempts before lockout <select id="set-attempts">${options}</select></label>
    <h3>Password policy</h3>
    <p class="muted">The shortest password anyone may set — at first-run setup, when a manager creates an account or sets a password, on the emailed-code reset, and when someone changes their own password in My Account. Longer minimums are stronger; existing passwords are not forced to change.</p>
    <label>Minimum password length <select id="set-pwmin">${Array.from({ length: 13 }, (_, i) => i + 8).map((n) => `<option value="${n}" ${n === (s.password_min_length || 8) ? 'selected' : ''}>${n} characters</option>`).join('')}</select></label>
    <h3>${esc(t('facility_time_title'))}</h3>
    <p class="muted">Displayed times and the missed-meal check use this time zone. A meal is flagged missed only after its cutoff, in this zone.</p>
    <label>${esc(t('timezone_label'))} <select id="set-tz">${tzOptions}</select></label>
    <h4>${esc(t('meal_hours_title'))}</h4>
    ${mealHoursHtml}
    <h3>${esc(t('kitchen_times_title'))}</h3>
    <p class="muted">How long a kitchen ticket may sit before its color warns the line — amber first, then red. The colors always show; sound is a separate kitchen-screen choice.</p>
    <div class="row"><label>${esc(t('warn_at_label'))} <input type="number" id="set-kwarn" min="1" max="240" value="${s.kitchen_warn_minutes != null ? s.kitchen_warn_minutes : 10}"></label><label>${esc(t('late_at_label'))} <input type="number" id="set-klate" min="1" max="240" value="${s.kitchen_late_minutes != null ? s.kitchen_late_minutes : 20}"></label></div>
    <h3>${esc(t('tables_title'))}</h3>
    <div id="set-tables"><p class="muted">${esc(t('loading'))}</p></div>
    <p><button class="btn" id="set-table-add">${esc(t('add_table'))}</button></p>
    <div id="set-allergen-review"></div>
    <h3>${esc(t('iddsi_mapping_title'))}</h3>
    <p class="muted">${esc(t('iddsi_mapping_body'))}</p>
    <div id="set-iddsi"><p class="muted">${esc(t('loading'))}</p></div>
    <h3>${esc(t('smtp_title'))}</h3>
    ${s.mail_configured
      ? '<p class="muted">Email sending is configured. Staff who forget a password can reset it from the sign-in screen with a code sent to the email on their account.</p>'
      : `<p class="error">Email sending is not configured — password-reset codes cannot be sent. Until email is set up below, the "Forgot password?" flow records the request but no email goes out, and a manager must reset passwords here under Staff &amp; roster instead.</p>
      <p class="muted">${esc(t('smtp_steps_intro'))}</p>
      <ol><li>${esc(t('smtp_step1'))}</li><li>${esc(t('smtp_step2'))}</li><li>${esc(t('smtp_step3'))}</li><li>${esc(t('smtp_step4'))}</li></ol>`}
    <button class="btn primary" id="set-save">Save</button> <span id="set-msg" class="muted"></span>`;
  $('set-save').addEventListener('click', async () => {
    try {
      const mealHours = {};
      for (const p of ['breakfast', 'lunch', 'dinner']) {
        mealHours[p] = { start: $(`mh-${p}-start`).value, cutoff: $(`mh-${p}-cutoff`).value };
      }
      state.settings = await api('/settings', { method: 'PATCH', body: { alcohol_enabled: $('set-alcohol').checked, login_attempts: Number($('set-attempts').value), password_min_length: Number($('set-pwmin').value), timezone: $('set-tz').value, meal_hours: mealHours, kitchen_warn_minutes: Number($('set-kwarn').value), kitchen_late_minutes: Number($('set-klate').value) } });
      $('set-msg').textContent = 'Saved.';
    } catch (e) { $('set-msg').textContent = e.message; }
  });
  $('set-table-add').addEventListener('click', () => openTableForm(null));
  loadTablesManager();
  loadAllergenReview();
  loadIddsiMapping();
}

// Phase 2 (RD-147): the IDDSI mapping screen — every legacy texture
// and liquid-thickness value in use, with a level dropdown per
// value. Nothing is pre-filled by the app: a value shows a level
// only after a manager assigns one here.
async function loadIddsiMapping() {
  const box = $('set-iddsi');
  if (!box) return;
  const data = await ensureIddsi(true);
  if (!data) { box.innerHTML = ''; return; }
  const rowHtml = (kind) => (r) => `<div class="result-row"><div><strong>${esc(r.legacy_value)}</strong> <span class="muted">(${r.uses} in use)</span>${r.iddsi_level == null ? ` <span class="badge caution">${esc(t('needs_mapping'))}</span>` : ''}</div>
    <label>${esc(t('col_level'))} <select data-iddsi-map="${kind}:${esc(r.legacy_value)}">${iddsiOptions(kind === 'liquid' ? 'drink' : 'food', r.iddsi_level)}</select></label></div>`;
  box.innerHTML =
    `<h4>${esc(t('texture_label'))}</h4>` + ((data.food || []).length ? data.food.map(rowHtml('food')).join('') : `<p class="muted">${esc(t('unmapped'))}</p>`) +
    `<h4>${esc(t('liquid_label'))}</h4>` + ((data.liquid || []).length ? data.liquid.map(rowHtml('liquid')).join('') : `<p class="muted">${esc(t('unmapped'))}</p>`) +
    `<span id="iddsi-msg" class="muted" role="status"></span>`;
  box.querySelectorAll('[data-iddsi-map]').forEach((sel) => sel.addEventListener('change', async () => {
    const [kind, ...rest] = sel.dataset.iddsiMap.split(':');
    const legacyValue = rest.join(':');
    try {
      await api('/iddsi/mappings', { method: 'PUT', body: { kind, legacy_value: legacyValue, iddsi_level: sel.value === '' ? null : Number(sel.value) } });
      $('iddsi-msg').textContent = t('mapping_saved');
      state.iddsiData = null;
      await ensureIddsi(true);
    } catch (e) { $('iddsi-msg').textContent = e.message; }
  }));
}

// ---------------- Family menu (public, Wave 5) ----------------
$('family-btn').addEventListener('click', async () => {
  const card = $('family-card');
  card.hidden = !card.hidden;
  if (card.hidden) return;
  try {
    const data = await api('/public/menu');
    const byPeriod = {};
    for (const i of data.items) { (byPeriod[i.meal_period] = byPeriod[i.meal_period] || []).push(i); }
    $('family-menu').innerHTML = Object.entries(byPeriod).map(([period, items]) =>
      `<h3 style="text-transform:capitalize">${esc(period)}</h3>` + items.map((i) => {
        const n = i.nutrition || {};
        const nut = data.nutrition_enabled === false ? 'Nutrition display is turned off'
          : Object.keys(n).length ? `${n.calories != null ? `${n.calories} cal` : ''}${n.sodium_mg != null ? ` · sodium ${n.sodium_mg} mg` : ''}${n.sugar_g != null ? ` · sugar ${n.sugar_g} g` : ''}${n.protein_g != null ? ` · protein ${n.protein_g} g` : ''}` : 'Nutrition: not entered';
        return `<div class="result-row"><div><strong>${esc(i.name)}</strong> <span class="muted">(${esc(i.category)})</span>${i.is_86d ? ' <span class="badge allergy">Sold out today</span>' : ''}<br><span class="muted">${esc(i.description || '')}</span><br><span class="muted">${esc(nut)}${i.allergen_tags.length ? ` · Contains: ${esc(i.allergen_tags.join(', '))}` : ''}</span></div></div>`;
      }).join('')).join('') || '<p class="muted">No menu published yet.</p>';
  } catch (e) { $('family-menu').innerHTML = `<p class="error">${esc(e.message)}</p>`; }
});

// ---------------- Voice-assisted ordering (Wave 5) ----------------
// An accelerator on the touch flow only: speech fills a note or triggers
// "the usual" / quick-repeat. Sending always goes through the normal
// review screen and the server-side dietary hard stops.
$('voice-btn').addEventListener('click', () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { $('voice-msg').textContent = 'Voice is not available in this browser — the touch flow works as usual.'; return; }
  const rec = new SR();
  rec.lang = state.lang === 'es' ? 'es-US' : 'en-US';
  $('voice-msg').textContent = 'Listening… say "usual", "repeat", or dictate a note for the last item added.';
  rec.onresult = (ev) => {
    const text = ev.results[0][0].transcript.trim();
    const lower = text.toLowerCase();
    $('voice-msg').textContent = `Heard: “${text}”`;
    if (lower.includes('usual')) { $('usual-btn').click(); return; }
    if (lower.includes('repeat') || lower.includes('last time') || lower.includes('otra vez')) { $('repeat-btn').click(); return; }
    const last = state.cart[state.cart.length - 1];
    if (last) { last.special_instructions = text; renderReview(); }
    else $('voice-msg').textContent = 'Add an item first, then dictate its note.';
  };
  rec.onerror = () => { $('voice-msg').textContent = 'Voice did not come through — the touch flow works as usual.'; };
  rec.start();
});

// ---------------- Handover notes (B-09) ----------------
async function loadHandover() {
  const rows = await api('/handover').catch(() => []);
  $('handover-list').innerHTML = rows.length ? rows.map((r) =>
    `<div class="seat-chip"><span>${esc(r.note)}<br><span class="muted">${esc(r.author_name || '')}${r.meal_period ? ` · ${esc(r.meal_period)}` : ''} · ${esc(new Date(r.created_at).toLocaleTimeString())}</span></span></div>`).join('')
    : '<p class="muted">No handover notes yet today.</p>';
}
$('handover-add').addEventListener('click', async () => {
  try {
    await api('/handover', { method: 'POST', body: { note: $('handover-note').value } });
    $('handover-note').value = '';
    $('handover-msg').textContent = 'Note added for the next shift.';
    loadHandover();
  } catch (e) { $('handover-msg').textContent = e.message; }
});

// ---------------- Pre-orders (Wave 3) ----------------
let poSearchTimer;
$('po-search').addEventListener('input', () => {
  clearTimeout(poSearchTimer);
  poSearchTimer = setTimeout(async () => {
    const q = $('po-search').value.trim();
    if (!q) { $('po-results').innerHTML = ''; return; }
    const rows = await api(`/residents?q=${encodeURIComponent(q)}`).catch(() => []);
    await ensureMenuAll();
    $('po-results').innerHTML = rows.map((r) =>
      residentCard(r, `<button class="btn small primary" data-po-pick="${r.id}" data-name="${esc(r.first_name)} ${esc(r.last_name)}">Plan for this resident</button>`)).join('');
    document.querySelectorAll('[data-po-pick]').forEach((b) => b.addEventListener('click', async () => {
      state.poResident = { id: b.dataset.poPick, name: b.dataset.name };
      state.poCart = [];
      $('po-for').textContent = `Pre-order for ${b.dataset.name} — ${$('po-date').value || 'pick a date'} · ${$('po-period').value}`;
      $('po-builder').hidden = false;
      await loadPoMenu();
      renderPoReview();
    }));
  }, 200);
});
async function loadPoMenu() {
  state.poMenu = await api(`/menu?meal_period=${encodeURIComponent($('po-period').value)}`).catch(() => []);
  $('po-menu').innerHTML = state.poMenu.map((i) => menuItemCard(i, `data-po-item="${i.id}"`)).join('');
  document.querySelectorAll('[data-po-item]').forEach((b) => b.addEventListener('click', () => {
    const item = state.poMenu.find((m) => m.id === b.dataset.poItem);
    state.poCart.push({ menu_item_id: item.id, item_name: item.name, quantity: 1 });
    renderPoReview();
  }));
}
$('po-period').addEventListener('change', () => { if (state.poResident) loadPoMenu(); });
function renderPoReview() {
  $('po-review').innerHTML = state.poCart.length ? state.poCart.map((c, i) => {
    // Phase 2 (RD-155): pre-order lines carry the same safety level
    // the server will return (mirror only — the server decides).
    const item = (state.poMenu || []).find((m) => m.id === c.menu_item_id);
    const a = item && state.poResident ? ResiView.assessItem(state.poResident.dietary || null, item, state.settings || {}, { mappings: state.iddsiMappings }) : null;
    return `<div class="seat-chip"><span>${esc(c.item_name)} ×${c.quantity} ${a ? levelChip(a.level) : ''}</span><button class="btn small" data-po-del="${i}">Remove</button></div>`;
  }).join('')
    : '<p class="muted">Nothing added yet.</p>';
  document.querySelectorAll('[data-po-del]').forEach((b) => b.addEventListener('click', () => { state.poCart.splice(Number(b.dataset.poDel), 1); renderPoReview(); }));
}
async function savePreorder(submit) {
  $('po-error').textContent = '';
  if (!state.poResident) { $('po-error').textContent = 'Pick a resident first.'; return; }
  if (!$('po-date').value) { $('po-error').textContent = 'Pick a service date.'; return; }
  if (!state.poCart.length) { $('po-error').textContent = 'Add at least one item.'; return; }
  try {
    const pre = await api('/preorders', { method: 'POST', body: { resident_id: state.poResident.id, service_date: $('po-date').value, meal_period: $('po-period').value, items: state.poCart.map((c) => ({ menu_item_id: c.menu_item_id, quantity: c.quantity })) } });
    if (submit) await api(`/preorders/${pre.id}/submit`, { method: 'POST' });
    state.poCart = []; $('po-builder').hidden = true;
    toast(submit ? 'Pre-order saved and sent for manager review.' : 'Pre-order saved (still open — submit it when ready).');
    if (pre.cautions && pre.cautions.length) {
      toast(`${t('cautions_recorded')} ${pre.cautions[0].item_name} — ${pre.cautions[0].conflicts[0] ? pre.cautions[0].conflicts[0].detail : ''}`, 'info', 7000);
    }
    loadPreorderList();
  } catch (e) {
    if (e.status === 422 && e.data.blocked) {
      $('po-error').textContent = 'Dietary hard stop: ' + e.data.blocked.flatMap((b) => b.conflicts.map((c) => c.detail)).join(' ');
    } else $('po-error').textContent = e.message;
  }
}
$('po-save').addEventListener('click', () => savePreorder(false));
$('po-submit').addEventListener('click', () => savePreorder(true));
async function loadPreorderList() {
  const rows = await api('/preorders').catch(() => []);
  $('po-list').innerHTML = rows.length ? rows.map((p) =>
    `<div class="result-row"><div><strong>${esc(p.resident_name || '')}</strong> · ${esc(p.service_date)} · ${esc(p.meal_period)} · <span class="status">${esc(p.status.replace('_', ' '))}</span><br><span class="muted">${p.items.map((i) => `${i.quantity}× ${esc(i.item_name)}`).join(', ')}</span>${p.review_note ? `<br><span class="muted">Manager: ${esc(p.review_note)}</span>` : ''}</div></div>`).join('')
    : '<p class="muted">No pre-orders yet.</p>';
}

// ---------------- Manager: meal plans (Wave 2) ----------------
async function loadPlans() {
  const plansList = await api('/plans').catch(() => []);
  const accounts = await api('/plans/accounts').catch(() => []);
  $('mtab-plans').innerHTML = `<h2>Meal plans</h2>` +
    plansList.map((p) => `<div class="result-row"><div><strong>${esc(p.name)}</strong> · ${esc(p.plan_type)} · allowance ${p.plan_type === 'credits' ? money(p.period_allowance) : `${p.period_allowance} ${esc(p.plan_type)}`} · overage: ${esc(p.overage_policy)} ${p.active ? '' : '· <span class="badge allergy">inactive</span>'}</div></div>`).join('') +
    `<h3>Create plan</h3><div class="row"><label>Plan name <input id="np-name" placeholder="Plan name"></label><label>Plan type <select id="np-type"><option>credits</option><option>meals</option><option>points</option></select></label><label>Period allowance (dollars for credits; meals/points as counts) <input id="np-allow" type="number" min="0" step="0.01" placeholder="Period allowance"></label><label>Overage <select id="np-over"><option>allow</option><option>block</option></select></label></div>
     <button class="btn primary" id="np-add">Create plan</button> <span id="np-msg" class="muted"></span>
     <h3>Resident accounts</h3>` +
    (accounts.length ? accounts.map((a) => `<div class="result-row"><div><strong>${esc(a.resident_name || '')}</strong> · Apt ${esc(a.apartment_number || '')} · ${esc(a.plan_name || '')} — balance <strong>${esc(a.balance_display || '')}</strong> <span class="muted">(${esc(a.period_label || '')})</span></div><span><label>Adjust units <input type="number" id="adj-${a.resident_id}" placeholder="+/- units" style="width:110px"></label> <button class="btn small" data-adj="${a.resident_id}">Adjust</button></span></div>`).join('') : '<p class="muted">No plan accounts yet.</p>') +
    `<h3>Assign a plan</h3><div class="row"><label>Search resident <input id="as-search" placeholder="Search resident by name or apartment #"></label><label>Plan <select id="as-plan">${plansList.filter((p) => p.active).map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label></div><div id="as-results"></div>
     <h3>New period</h3><p class="muted">Resetting the period restores every account to its plan allowance and writes a ledger row per account.</p>
     <button class="btn" id="plan-reset">Reset period for all accounts</button> <span id="plan-reset-msg" class="muted"></span>
     <h3>Recent ledger</h3><div id="plan-txns"><p class="muted">Loading…</p></div>`;
  $('np-add').addEventListener('click', async () => {
    try {
      // Phase 1 (RD-141): a credits allowance is money — entered in
      // dollars, stored in cents, like menu prices. Meals/points
      // allowances are counts and pass through unchanged.
      const allowance = $('np-type').value === 'credits'
        ? ResiView.dollarsToCents($('np-allow').value)
        : Number($('np-allow').value) || 0;
      await api('/plans', { method: 'POST', body: { name: $('np-name').value, plan_type: $('np-type').value, period_allowance: allowance, overage_policy: $('np-over').value } });
      loadPlans();
    } catch (e) { $('np-msg').textContent = e.message; }
  });
  $('plan-reset').addEventListener('click', async () => {
    if (!(await dlgConfirm(t('confirm_plan_reset'), { title: t('dlg_ok'), danger: true }))) return;
    const r = await api('/plans/reset-period', { method: 'POST', body: {} });
    $('plan-reset-msg').textContent = `Reset ${r.accounts_reset} account(s) for ${r.period_label}.`;
    loadPlans();
  });
  document.querySelectorAll('[data-adj]').forEach((b) => b.addEventListener('click', async () => {
    const amount = Number($(`adj-${b.dataset.adj}`).value);
    if (!amount) return;
    await api(`/plans/accounts/${b.dataset.adj}/adjust`, { method: 'POST', body: { amount_units: amount, note: 'Manager adjustment (backend)' } });
    loadPlans();
  }));
  let asTimer;
  $('as-search').addEventListener('input', () => {
    clearTimeout(asTimer);
    asTimer = setTimeout(async () => {
      const q = $('as-search').value.trim();
      if (!q) { $('as-results').innerHTML = ''; return; }
      const rows = await api(`/residents?q=${encodeURIComponent(q)}`).catch(() => []);
      $('as-results').innerHTML = rows.map((r) => `<div class="result-row"><div><strong>${esc(r.first_name)} ${esc(r.last_name)}</strong> · Apt ${esc(r.apartment_number)}</div><button class="btn small" data-assign="${r.id}">Assign selected plan</button></div>`).join('');
      document.querySelectorAll('[data-assign]').forEach((b) => b.addEventListener('click', async () => {
        await api('/plans/assign', { method: 'POST', body: { resident_id: b.dataset.assign, plan_id: $('as-plan').value } });
        loadPlans();
      }));
    }, 200);
  });
  const txns = await api('/plans/transactions').catch(() => []);
  $('plan-txns').innerHTML = txns.length ? txns.slice(0, 20).map((t) => `<div class="seat-chip"><span>${esc(t.kind)} · ${t.amount_units} units · balance after ${t.balance_after}<br><span class="muted">${esc(t.note || '')} · ${esc(new Date(t.created_at).toLocaleString())}</span></span></div>`).join('') : '<p class="muted">No ledger rows yet.</p>';
}

// ---------------- Manager: pre-order review (Wave 3) ----------------
async function loadManagerPreorders() {
  const rows = await api('/preorders').catch(() => []);
  const render = (list) => list.length ? list.map((p) =>
    `<div class="result-row"><div><strong>${esc(p.resident_name || '')}</strong> (Apt ${esc(p.apartment_number || '')}) · ${esc(p.service_date)} · ${esc(p.meal_period)} · <span class="status">${esc(p.status.replace('_', ' '))}</span><br><span class="muted">${p.items.map((i) => `${i.quantity}× ${esc(i.item_name)}`).join(', ')}</span>${p.review_note ? `<br><span class="muted">Note: ${esc(p.review_note)}</span>` : ''}</div>` +
    `<span>${p.status === 'pending_review' ? `<button class="btn small primary" data-review="${p.id}:approved">Approve</button> <button class="btn small" data-review="${p.id}:needs_adjustment">Needs adjustment</button> <button class="btn small" data-review="${p.id}:no_service">No service</button>` : ''}${p.status === 'approved' ? `<button class="btn small primary" data-release="${p.id}">Release to kitchen</button>` : ''}</span></div>`).join('')
    : '<p class="muted">Nothing here.</p>';
  $('mtab-preorders').innerHTML = `<h2>Pre-orders</h2><h3>Awaiting review</h3>${render(rows.filter((p) => p.status === 'pending_review'))}<h3>Approved — ready to release</h3>${render(rows.filter((p) => p.status === 'approved'))}<h3>All pre-orders</h3>${render(rows)}`;
  document.querySelectorAll('[data-review]').forEach((b) => b.addEventListener('click', async () => {
    const [id, decision] = b.dataset.review.split(':');
    let note = '';
    if (decision !== 'approved') {
      note = await dlgPrompt({ title: t('review_note_label'), label: t('review_note_label') });
      if (note === null) return; // dialog cancelled — no review is sent
    }
    await api(`/preorders/${id}/review`, { method: 'POST', body: { decision, note } });
    loadManagerPreorders();
  }));
  document.querySelectorAll('[data-release]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/preorders/${b.dataset.release}/release`, { method: 'POST', body: {} }); loadManagerPreorders(); }
    catch (e) { toast(e.message, 'error'); }
  }));
}

// ---------------- Self-ordering (Wave 5) ----------------
// Phase 4 (RD-169): the read-aloud toggle rides the kiosk screen.
$('self-speak').addEventListener('click', () => {
  state.speak = !state.speak;
  storeSet('rd-kiosk-speak', state.speak ? '1' : '0');
  renderSpeakToggle();
  if (state.speak) speak(t('kiosk_speak_on'));
});
let selfSearchTimer;
$('self-search').addEventListener('input', () => {
  clearTimeout(selfSearchTimer);
  selfSearchTimer = setTimeout(async () => {
    const q = $('self-search').value.trim();
    if (!q) { $('self-results').innerHTML = ''; return; }
    const rows = await api(`/residents?q=${encodeURIComponent(q)}`).catch(() => []);
    await ensureMenuAll();
    $('self-results').innerHTML = rows.map((r) =>
      residentCard(r, `<button class="btn primary" data-self-pick="${r.id}" data-name="${esc(r.first_name)} ${esc(r.last_name)}" data-reviewed="${r.dietary && r.dietary.reviewed_at ? '1' : '0'}">${esc(t('self_this_is_me'))}</button>`)).join('');
    document.querySelectorAll('[data-self-pick]').forEach((b) => b.addEventListener('click', async () => {
      state.selfResident = { id: b.dataset.selfPick, name: b.dataset.name };
      state.selfCart = [];
      state.selfKey = null;
      // Phase 4 (RD-168): a resident whose dietary record is not
      // reviewed gets the staff-help message in words AND voice —
      // never a silent pass. (The server still records the
      // not-reviewed caution on anything they send.)
      state.selfReviewed = b.dataset.reviewed === '1';
      const nr = $('self-not-reviewed');
      if (nr) { nr.hidden = state.selfReviewed; nr.textContent = t('kiosk_not_reviewed'); }
      $('self-for').textContent = `${t('kiosk_for')} ${b.dataset.name}`;
      $('self-builder').hidden = false;
      speak(`${t('kiosk_for')} ${b.dataset.name}`);
      if (!state.selfReviewed) speak(t('kiosk_not_reviewed'));
      await loadSelfMenu();
      renderSelfReview();
      checkSelfFeedback();
    }));
  }, 200);
});
async function loadSelfMenu() {
  const items = await api(`/menu?meal_period=${encodeURIComponent($('self-period').value)}`).catch(() => []);
  $('self-menu').innerHTML = items.map((i) => menuItemCard(i, `data-self-item="${i.id}" data-name="${esc(i.name)}"`)).join('');
  document.querySelectorAll('[data-self-item]').forEach((b) => b.addEventListener('click', () => {
    state.selfCart.push({ menu_item_id: b.dataset.selfItem, item_name: b.dataset.name, quantity: 1 });
    renderSelfReview();
    speak(`${b.dataset.name} — ${t('kiosk_added')}`);
  }));
}
$('self-period').addEventListener('change', () => { if (state.selfResident) loadSelfMenu(); });
// Wave 9: the only feedback prompt on the resident surfaces. After a
// resident's order has been served (kiosk) or delivered (in-room),
// this offers one tap to rate it, with an optional comment. It never
// appears for open orders — the API decides what is due.
async function checkSelfFeedback() {
  const box = $('self-feedback');
  if (!box || !state.selfResident || !feat('resident_feedback')) { if (box) box.innerHTML = ''; return; }
  const due = await api(`/residents/${state.selfResident.id}/feedback-due`).catch(() => null);
  if (!due || !due.order_id) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="fb-card"><h3>How was your ${esc(due.meal_period || 'meal')}?</h3>
    <p class="muted">Tap a face to rate the meal that was ${due.status === 'delivered' ? 'brought to your room' : 'served to you'}.</p>
    <div class="fb-faces">${RATING_FACES.map((f, i) => `<button class="fb-face big" data-self-rate="${i + 1}" title="${i + 1} of 5" aria-label="Rate ${i + 1} of 5">${f}</button>`).join('')}</div>
    <label>Anything to tell the kitchen? (optional)<input id="self-fb-comment" placeholder="Optional comment"></label>
    <p id="self-fb-msg" class="muted" role="status"></p></div>`;
  box.querySelectorAll('[data-self-rate]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await api(`/orders/${due.order_id}/feedback`, { method: 'POST', body: { rating: Number(b.dataset.selfRate), comment: $('self-fb-comment').value } });
      box.innerHTML = '<div class="fb-card"><h3>Thank you! 💚</h3><p class="muted">Your rating helps the kitchen team. It has been shared with the dining manager.</p></div>';
    } catch (e) { $('self-fb-msg').textContent = e.message; }
  }));
}
function renderSelfReview() {
  $('self-review').innerHTML = state.selfCart.length ? state.selfCart.map((c, i) =>
    `<div class="seat-chip"><span>${esc(c.item_name)} ×${c.quantity}</span><button class="btn small" data-self-del="${i}">${esc(t('remove'))}</button></div>`).join('')
    : `<p class="muted">${esc(t('self_nothing'))}</p>`;
  document.querySelectorAll('[data-self-del]').forEach((b) => b.addEventListener('click', () => { state.selfCart.splice(Number(b.dataset.selfDel), 1); renderSelfReview(); }));
}
$('self-send').addEventListener('click', async () => {
  const btn = $('self-send');
  $('self-error').textContent = ''; $('self-msg').textContent = '';
  if (!state.selfCart.length) { $('self-error').textContent = t('self_add_first'); speak(t('self_add_first')); return; }
  setBusy(btn, true, 'Sending…');
  // Phase 3 (RD-166): the kiosk send carries an idempotency key
  // too, kept on the cart so a retry of THIS send reuses it.
  if (!state.selfKey) state.selfKey = newClientKey();
  const payload = { resident_id: state.selfResident.id, meal_period: $('self-period').value, mode: $('self-mode').value, items: state.selfCart.map((c) => ({ menu_item_id: c.menu_item_id, quantity: c.quantity })), client_key: state.selfKey };
  try {
    const sent = await api('/self-orders', { method: 'POST', body: payload });
    state.selfCart = [];
    state.selfKey = null;
    renderSelfReview();
    // Phase 4 (RD-169): the outcome is spoken as well as shown —
    // sent, and (when the server recorded cautions) the simple
    // caution line too.
    const sentMsg = $('self-mode').value === 'in_room' ? t('kiosk_sent_room') : t('kiosk_sent');
    $('self-msg').textContent = sentMsg;
    speak(sentMsg);
    if (sent && Array.isArray(sent.cautions) && sent.cautions.length) {
      $('self-msg').textContent = `${sentMsg} ${t('kiosk_caution')}`;
      speak(t('kiosk_caution'));
    }
    checkSelfFeedback();
  } catch (e) {
    if (isNetworkError(e)) {
      // Not sent — and the screen says so in resident-sized words.
      // The send waits in Pending sends with its key; the cart
      // stays exactly as the resident built it.
      addPendingSend({ kind: 'self', client_key: payload.client_key, payload, label: `${state.selfResident.name || ''} · ${payload.meal_period}`, at: new Date().toISOString() });
      $('self-error').textContent = `⏳ ${t('not_sent')}: ${t('not_sent_body')}`;
      speak(t('not_sent'));
    } else if (e.status === 422) {
      // Phase 4 (RD-168): the hard stop, in plain words, shown and
      // spoken. No override exists on this channel by design: a
      // staff member helps the resident choose another dish.
      $('self-error').textContent = t('kiosk_blocked');
      speak(t('kiosk_blocked'));
    } else {
      $('self-error').textContent = e.message;
    }
  } finally { setBusy(btn, false); }
});

// ---------------- Phase 4: family view (RD-170..RD-173, RD-177) --
// A family session is a different kind of session from a staff
// session (different cookie, different account type). This view is
// the family's whole world: their resident's menu, guest-meal
// booking, preferences, reservations, events, and the birthday.
// Nothing here can reach a staff route — the server answers a
// family cookie with 401 everywhere else.
function famStatus(status) {
  const key = {
    pending_review: 'fam_status_pending_review', pending: 'fam_status_pending',
    approved: 'fam_status_approved', declined: 'fam_status_declined',
    released: 'fam_status_released', cancelled: 'fam_status_cancelled', booked: 'fam_status_booked',
  }[status];
  return key ? t(key) : status;
}
function showFamily() {
  $('boot-loading').hidden = true;
  $('view-login').hidden = true;
  for (const v of ['view-server', 'view-kitchen', 'view-manager', 'view-self', 'view-account']) { const el = $(v); if (el) el.hidden = true; }
  $('view-switcher').hidden = true;
  $('owner-guard').hidden = true;
  document.body.classList.remove('kiosk-mode');
  const view = $('view-family'); if (view) view.hidden = false;
  $('signout').hidden = false;
  $('account-btn').hidden = true;
  $('demo-badge').hidden = true;
  $('who').textContent = state.fam ? state.fam.full_name : '';
  loadFamilyHome();
}
let famMenuItems = [];
let famTables = [];
async function loadFamilyHome() {
  const me = await api('/family/me').catch(() => null);
  if (!me) { showLogin(); return; }
  state.fam = me;
  const waiting = $('fam-waiting');
  const main = $('fam-main');
  if (!me.consent || !me.resident) {
    if (waiting) waiting.hidden = false;
    if (main) main.hidden = true;
    return;
  }
  if (waiting) waiting.hidden = true;
  if (main) main.hidden = false;
  $('fam-resident-line').textContent = `${t('fam_for')} ${me.resident.name} · Apt ${me.resident.apartment_number}`;
  for (const id of ['fam-bk-date', 'fam-res-date']) { const el = $(id); if (el && !el.value) el.value = new Date().toISOString().slice(0, 10); }
  const [menu, home] = await Promise.all([
    api('/family/menu').catch(() => null),
    api('/family/home').catch(() => null),
  ]);
  if (menu) { famMenuItems = menu.items || []; renderFamMenu(); renderFamDishPickers(); }
  if (home) { famTables = home.tables || []; renderFamDishPickers(); renderFamHome(home); }
  loadFamBookings();
  loadFamPreferences();
}
function renderFamMenu() {
  const box = $('fam-menu');
  if (!box) return;
  box.innerHTML = ['breakfast', 'lunch', 'dinner'].map((p) => {
    const rows = famMenuItems.filter((i) => i.meal_period === p);
    if (!rows.length) return '';
    return `<h3>${esc(p)}</h3>` + rows.map((i) => `<div class="fam-dish">${i.photo_data_url ? `<img class="mi-photo" src="${esc(i.photo_data_url)}" alt="" loading="lazy">` : miArt(i.category)}<div><strong>${esc(i.name)}</strong>${i.is_86d ? ` · ${esc(t('reason_sold_out'))}` : ''}<br><span class="muted">${esc(i.description || '')}${i.allergen_tags && i.allergen_tags.length ? ` · Contains: ${esc(i.allergen_tags.join(', '))}` : ''}</span></div></div>`).join('');
  }).join('');
}
function famDishChecks(containerId, items) {
  const box = $(containerId);
  if (!box) return;
  box.innerHTML = items.length ? items.map((i) => `<label class="fam-check"><input type="checkbox" value="${esc(i.id)}" ${i.is_86d ? 'disabled' : ''}> ${i.photo_data_url ? `<img class="mi-photo" src="${esc(i.photo_data_url)}" alt="" loading="lazy">` : ''}<span>${esc(i.name)}${i.is_86d ? ` · ${esc(t('reason_sold_out'))}` : ''}</span></label>`).join('')
    : `<p class="muted">${esc(t('self_nothing'))}</p>`;
}
function renderFamDishPickers() {
  const periodEl = $('fam-bk-period');
  if (!periodEl) return;
  const items = famMenuItems.filter((i) => i.meal_period === periodEl.value);
  famDishChecks('fam-bk-resident-dishes', items);
  famDishChecks('fam-bk-guest-dishes', items);
  const sel = $('fam-pref-dish');
  if (sel) {
    const cur = sel.value;
    sel.innerHTML = '<option value="">—</option>' + famMenuItems.map((i) => `<option value="${esc(i.id)}">${esc(i.name)}</option>`).join('');
    if (cur) sel.value = cur;
  }
  for (const id of ['fam-bk-table', 'fam-res-table']) {
    const s = $(id); if (!s) continue;
    const cur = s.value;
    s.innerHTML = (id === 'fam-bk-table' ? '<option value="">—</option>' : '') + famTables.map((tb) => `<option value="${esc(tb.id)}">${esc(tb.label)}</option>`).join('');
    if (cur) s.value = cur;
  }
}
function renderFamHome(home) {
  const r = home.resident || {};
  const bBox = $('fam-birthday');
  if (bBox) {
    if (r.birthday_today) bBox.innerHTML = `<p class="fam-note">🎂 ${esc(t('fam_birthday'))} — ${esc(t('fam_today'))}!</p>`;
    else if (r.next_birthday) bBox.innerHTML = `<p class="muted">🎂 ${esc(t('fam_birthday'))}: ${esc(r.next_birthday.date)} (${esc(t('fam_in_days').replace('{n}', r.next_birthday.days_until))})</p>`;
    else bBox.innerHTML = '';
  }
  const eBox = $('fam-events');
  if (eBox) {
    eBox.innerHTML = (home.events && home.events.length) ? home.events.map((e) => `<div class="result-row"><div><strong>${esc(e.title)}</strong><br><span class="muted">${esc(e.date)}${e.meal_period ? ` · ${esc(e.meal_period)}` : ` · ${esc(t('fam_all_day'))}`}${e.venue ? ` · ${esc(e.venue)}` : ''}${e.note ? `<br>${esc(e.note)}` : ''}</span></div></div>`).join('')
      : `<p class="muted">${esc(t('fam_none_events'))}</p>`;
  }
  const rBox = $('fam-res-list');
  if (rBox) {
    rBox.innerHTML = (home.reservations && home.reservations.length) ? home.reservations.map((x) => `<div class="result-row"><div><strong>${esc(x.table_label || '')}</strong> · ${esc(x.service_date)} · ${esc(x.meal_period)}<br><span class="muted">${x.party_size} · ${esc(famStatus(x.status))}${x.guest_name ? ` · ${esc(x.guest_name)}` : ''}</span></div>${x.booked_by === 'family' ? `<button class="btn small" data-fam-res-cancel="${esc(x.id)}">${esc(t('cancel'))}</button>` : ''}</div>`).join('')
      : `<p class="muted">${esc(t('fam_none_res'))}</p>`;
    rBox.querySelectorAll('[data-fam-res-cancel]').forEach((b) => b.addEventListener('click', async () => {
      try { await api(`/family/reservations/${b.dataset.famResCancel}/cancel`, { method: 'POST' }); loadFamilyHome(); }
      catch (e) { toast(e.message, 'error'); }
    }));
  }
}
async function loadFamBookings() {
  const box = $('fam-bookings');
  if (!box) return;
  const rows = await api('/family/guest-meals').catch(() => []);
  box.innerHTML = rows.length ? rows.map((g) => `<div class="result-row"><div><strong>${esc(g.service_date)} · ${esc(g.meal_period)}</strong> — ${esc(famStatus(g.status))}<br><span class="muted">${g.resident_items.map((i) => `${esc(i.item_name)} ×${i.quantity}`).join(', ') || '—'}${g.guest_items.length ? `<br>${esc(t('guests_word'))}: ${g.guest_items.map((i) => `${esc(i.item_name)} ×${i.quantity}`).join(', ')}` : ''}${g.review_note ? `<br>${esc(g.review_note)}` : ''}</span></div>${['pending_review', 'approved'].includes(g.status) ? `<button class="btn small" data-fam-gm-cancel="${esc(g.id)}">${esc(t('cancel'))}</button>` : ''}</div>`).join('')
    : `<p class="muted">${esc(t('fam_none_bookings'))}</p>`;
  box.querySelectorAll('[data-fam-gm-cancel]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/family/guest-meals/${b.dataset.famGmCancel}/cancel`, { method: 'POST' }); loadFamBookings(); }
    catch (e) { toast(e.message, 'error'); }
  }));
}
async function loadFamPreferences() {
  const box = $('fam-prefs');
  if (!box) return;
  const rows = await api('/family/preferences').catch(() => []);
  box.innerHTML = rows.length ? rows.map((p) => `<div class="result-row"><div><strong>${esc(t(p.kind === 'like' ? 'fam_like' : p.kind === 'dislike' ? 'fam_dislike' : 'fam_note_kind'))}</strong> — ${esc(famStatus(p.status))}<br><span class="muted">${esc(p.text)}${p.item_name ? ` · ${esc(p.item_name)}` : ''}${p.review_note ? `<br>${esc(p.review_note)}` : ''}</span></div></div>`).join('')
    : `<p class="muted">${esc(t('fam_none_prefs'))}</p>`;
}
$('fam-login-btn').addEventListener('click', async () => {
  const btn = $('fam-login-btn');
  $('fam-login-error').textContent = '';
  setBusy(btn, true, '…');
  try {
    await api('/family/login', { method: 'POST', body: { email: $('fam-email').value.trim(), password: $('fam-pass').value } });
    const me = await api('/family/me');
    state.fam = me;
    showFamily();
  } catch (e) { $('fam-login-error').textContent = e.message; }
  finally { setBusy(btn, false); }
});
$('fam-accept-btn').addEventListener('click', async () => {
  const btn = $('fam-accept-btn');
  $('fam-accept-error').textContent = ''; $('fam-accept-msg').textContent = '';
  let token = $('fam-invite-code').value.trim();
  const m = token.match(/invite=([A-Za-z0-9_-]+)/);
  if (m) token = m[1];
  setBusy(btn, true, '…');
  try {
    await api('/family/invite/accept', { method: 'POST', body: { token, password: $('fam-new-pass').value } });
    $('fam-accept-msg').textContent = t('fam_created');
    $('fam-invite-code').value = ''; $('fam-new-pass').value = '';
  } catch (e) { $('fam-accept-error').textContent = e.message; }
  finally { setBusy(btn, false); }
});
$('fam-bk-period').addEventListener('change', renderFamDishPickers);
$('fam-bk-btn').addEventListener('click', async () => {
  const checked = (id) => [...document.querySelectorAll(`#${id} input[type="checkbox"]:checked`)].map((c) => ({ menu_item_id: c.value, quantity: 1 }));
  $('fam-bk-msg').textContent = '';
  try {
    await api('/family/guest-meals', { method: 'POST', body: {
      service_date: $('fam-bk-date').value, meal_period: $('fam-bk-period').value,
      table_id: $('fam-bk-table').value || null,
      guest_name: $('fam-bk-guest-name').value, guest_count: Number($('fam-bk-guest-count').value) || 1,
      resident_items: checked('fam-bk-resident-dishes'), guest_items: checked('fam-bk-guest-dishes'),
    } });
    $('fam-bk-msg').textContent = t('fam_booked');
    loadFamBookings();
  } catch (e) { $('fam-bk-msg').textContent = e.message; }
});
$('fam-pref-btn').addEventListener('click', async () => {
  $('fam-pref-msg').textContent = '';
  try {
    await api('/family/preferences', { method: 'POST', body: {
      kind: $('fam-pref-kind').value, text: $('fam-pref-text').value,
      menu_item_id: $('fam-pref-dish').value || null,
    } });
    $('fam-pref-msg').textContent = t('fam_pref_sent');
    $('fam-pref-text').value = '';
    loadFamPreferences();
  } catch (e) { $('fam-pref-msg').textContent = e.message; }
});
$('fam-res-btn').addEventListener('click', async () => {
  $('fam-res-msg').textContent = '';
  try {
    await api('/family/reservations', { method: 'POST', body: {
      table_id: $('fam-res-table').value, service_date: $('fam-res-date').value,
      meal_period: $('fam-res-period').value, party_size: Number($('fam-res-size').value) || 2,
      guest_name: $('fam-res-guest').value,
    } });
    $('fam-res-msg').textContent = t('fam_res_booked');
    loadFamilyHome();
  } catch (e) { $('fam-res-msg').textContent = e.status === 409 ? t('fam_res_conflict') : e.message; }
});

// ---------------- Phase 4: manager Family & events tab (RD-177) --
async function loadManagerFamily() {
  const box = $('mtab-family');
  if (!box) return;
  const [residents, tables, invites, accounts, prefs, gms, bdays, events] = await Promise.all([
    api('/residents').catch(() => []),
    api('/tables').catch(() => []),
    api('/family-admin/invites').catch(() => []),
    api('/family-admin/accounts').catch(() => []),
    api('/family-admin/preferences').catch(() => []),
    api('/family-admin/guest-meals').catch(() => []),
    api('/residents/birthdays/upcoming').catch(() => ({ birthdays: [] })),
    api('/events?days=60').catch(() => []),
  ]);
  const resOptions = (sel) => residents.map((r) => `<option value="${esc(r.id)}" ${sel === r.id ? 'selected' : ''}>${esc(r.first_name)} ${esc(r.last_name)} · Apt ${esc(r.apartment_number)}</option>`).join('');
  const tableOptions = tables.map((tb) => `<option value="${esc(tb.id)}">${esc(tb.label)}</option>`).join('');
  const dishLine = (items) => items.map((i) => `${esc(i.item_name)} ×${i.quantity}`).join(', ') || '—';
  box.innerHTML = `<h2>${esc(t('mf_title'))}</h2>
  <h3>${esc(t('mf_invites'))}</h3>
  <p class="muted">${esc(t('mf_invite_note'))}</p>
  <div class="row"><label>${esc(t('tab_residents'))} <select id="mf-inv-resident">${resOptions()}</select></label><label>${esc(t('mf_family_name'))} <input id="mf-inv-name"></label><label>${esc(t('fam_email'))} <input id="mf-inv-email" type="email"></label></div>
  <button class="btn primary" id="mf-inv-btn">${esc(t('mf_create_invite'))}</button>
  <div id="mf-inv-result"></div>
  <div>${invites.map((v) => `<div class="result-row"><div><strong>${esc(v.family_name)}</strong> · ${esc(v.email)}<br><span class="muted">${esc(t('mf_invited_for'))}: ${esc(v.resident_name || '')} · ${esc(v.status)} · → ${esc(fmtDateTime(v.expires_at))}</span></div>${v.status === 'pending' ? `<button class="btn small" data-mf-inv-revoke="${esc(v.id)}">${esc(t('mf_revoke_invite'))}</button>` : ''}</div>`).join('') || `<p class="muted">—</p>`}</div>
  <h3>${esc(t('mf_accounts'))}</h3>
  <p class="muted">${esc(t('mf_consent_note'))}</p>
  <div>${accounts.map((a) => `<div class="result-row"><div><strong>${esc(a.full_name)}</strong> · ${esc(a.email)}${a.active ? '' : ' · 🚫'}<br><span class="muted">${a.invited_for ? `${esc(t('mf_invited_for'))}: ${esc(a.invited_for.name)} · ` : ''}${a.consent ? `✓ ${esc(a.consent.resident_name || '')} · ${esc(fmtDateTime(a.consent.granted_at))}` : esc(t('mf_no_consent'))}</span></div><span>${a.consent ? `<button class="btn small" data-mf-consent-revoke="${esc(a.consent.id)}">${esc(t('mf_revoke'))}</button>` : `<button class="btn small primary" data-mf-consent-grant="${esc(a.id)}" data-mf-invited-for="${a.invited_for ? esc(a.invited_for.resident_id) : ''}">${esc(t('mf_grant'))}</button>`} ${a.active ? `<button class="btn small" data-mf-deactivate="${esc(a.id)}">${esc(t('mf_deactivate'))}</button>` : ''}</span></div>`).join('') || `<p class="muted">—</p>`}</div>
  <h3>${esc(t('mf_pref_queue'))}</h3>
  <div>${prefs.map((p) => `<div class="result-row"><div><strong>${esc(p.resident_name || '')}</strong> · ${esc(p.family_name || '')} · ${esc(p.kind)}${p.item_name ? ` · ${esc(p.item_name)}` : ''} — ${esc(famStatus(p.status))}<br><span class="muted">${esc(p.text)}${p.review_note ? `<br>${esc(p.review_note)}` : ''}</span></div>${p.status === 'pending' ? `<span><button class="btn small primary" data-mf-pref-ok="${esc(p.id)}">${esc(t('mf_approve'))}</button> <button class="btn small" data-mf-pref-no="${esc(p.id)}">${esc(t('mf_decline'))}</button></span>` : ''}</div>`).join('') || `<p class="muted">—</p>`}</div>
  <h3>${esc(t('mf_gm_queue'))}</h3>
  <div>${gms.map((g) => `<div class="result-row"><div><strong>${esc(g.resident_name || '')}</strong> · ${esc(g.service_date)} · ${esc(g.meal_period)} — ${esc(famStatus(g.status))}<br><span class="muted">${esc(t('fam_resident_dishes'))}: ${dishLine(g.resident_items)}<br>${esc(t('fam_guest_dishes'))} (${esc(g.guest_name || 'Guest')} ×${g.guest_count || 1}): ${dishLine(g.guest_items)}${g.review_note ? `<br>${esc(g.review_note)}` : ''}</span></div>${g.status === 'pending_review' ? `<span><button class="btn small primary" data-mf-gm-ok="${esc(g.id)}">${esc(t('mf_approve'))}</button> <button class="btn small" data-mf-gm-no="${esc(g.id)}">${esc(t('mf_decline'))}</button></span>` : g.status === 'approved' ? `<button class="btn small primary" data-mf-gm-release="${esc(g.id)}">${esc(t('mf_release'))}</button>` : ''}</div>`).join('') || `<p class="muted">—</p>`}</div>
  <h3>${esc(t('mf_reservations'))}</h3>
  <div class="row"><label>${esc(t('fam_date'))} <input id="mf-res-date" type="date"></label><label>${esc(t('tab_residents'))} <select id="mf-res-resident">${resOptions()}</select></label><label>${esc(t('fam_table'))} <select id="mf-res-table">${tableOptions}</select></label><label>${esc(t('meal'))} <select id="mf-res-period"><option>breakfast</option><option>lunch</option><option>dinner</option></select></label><label>${esc(t('fam_party_size'))} <input id="mf-res-size" type="number" min="1" max="50" value="2"></label></div>
  <button class="btn primary" id="mf-res-btn">${esc(t('fam_res_btn'))}</button> <span id="mf-res-msg" class="muted"></span>
  <div id="mf-res-list"><p class="muted">…</p></div>
  <h3>${esc(t('mf_events'))}</h3>
  <div class="row"><label>${esc(t('mf_event_title'))} <input id="mf-ev-title"></label><label>${esc(t('fam_date'))} <input id="mf-ev-date" type="date"></label><label>${esc(t('meal'))} <select id="mf-ev-period"><option value="">${esc(t('fam_all_day'))}</option><option>breakfast</option><option>lunch</option><option>dinner</option></select></label><label>${esc(t('venue_label'))} <input id="mf-ev-venue"></label><label>${esc(t('notes_label'))} <input id="mf-ev-note"></label></div>
  <button class="btn primary" id="mf-ev-btn">${esc(t('mf_add_event'))}</button> <span id="mf-ev-msg" class="muted"></span>
  <div>${events.map((e) => `<div class="result-row"><div><strong>${esc(e.title)}</strong><br><span class="muted">${esc(e.date)}${e.meal_period ? ` · ${esc(e.meal_period)}` : ` · ${esc(t('fam_all_day'))}`}${e.venue ? ` · ${esc(e.venue)}` : ''}${e.note ? `<br>${esc(e.note)}` : ''}</span></div><button class="btn small" data-mf-ev-del="${esc(e.id)}">${esc(t('remove'))}</button></div>`).join('') || `<p class="muted">—</p>`}</div>
  <h3>${esc(t('mf_birthdays'))}</h3>
  <div>${(bdays.birthdays || []).map((b) => `<div class="result-row"><div><strong>${esc(b.name)}</strong> · Apt ${esc(b.apartment_number || '')}<br><span class="muted">🎂 ${esc(b.date)} · ${b.days_until === 0 ? esc(t('fam_today')) : esc(t('fam_in_days').replace('{n}', b.days_until))}${b.turning_age ? ` · ${esc(t('mf_turning'))} ${b.turning_age}` : ''}</span></div></div>`).join('') || `<p class="muted">—</p>`}</div>`;
  const reload = () => loadManagerFamily();
  const mfDate = $('mf-res-date'); if (mfDate && !mfDate.value) mfDate.value = new Date().toISOString().slice(0, 10);
  const mfEvDate = $('mf-ev-date'); if (mfEvDate && !mfEvDate.value) mfEvDate.value = new Date().toISOString().slice(0, 10);
  const loadResList = async () => {
    const d = $('mf-res-date').value;
    const data = await api(`/reservations${d ? `?date=${encodeURIComponent(d)}` : ''}`).catch(() => ({ reservations: [] }));
    $('mf-res-list').innerHTML = (data.reservations || []).map((x) => `<div class="result-row"><div><strong>${esc(x.table_label || '')}</strong> · ${esc(x.meal_period)} · ${esc(x.resident_name || '')}<br><span class="muted">${x.party_size} · ${esc(famStatus(x.status))}${x.guest_name ? ` · ${esc(x.guest_name)}` : ''} · ${esc(x.booked_by)}</span></div>${x.status === 'booked' ? `<button class="btn small" data-mf-res-cancel="${esc(x.id)}">${esc(t('cancel'))}</button>` : ''}</div>`).join('') || `<p class="muted">${esc(t('res_none'))}</p>`;
    $('mf-res-list').querySelectorAll('[data-mf-res-cancel]').forEach((b) => b.addEventListener('click', async () => {
      try { await api(`/reservations/${b.dataset.mfResCancel}/cancel`, { method: 'POST' }); loadResList(); }
      catch (e) { toast(e.message, 'error'); }
    }));
  };
  loadResList();
  $('mf-res-date').addEventListener('change', loadResList);
  $('mf-inv-btn').addEventListener('click', async () => {
    try {
      const inv = await api('/family-admin/invites', { method: 'POST', body: { resident_id: $('mf-inv-resident').value, family_name: $('mf-inv-name').value, email: $('mf-inv-email').value } });
      $('mf-inv-result').innerHTML = `<div class="warn-box"><strong>${esc(t('mf_invite_created'))}</strong><br><span class="secret-inline">${esc(`${location.origin}${inv.invite_path}`)}</span><br><span class="muted">${esc(t('fam_invite_code'))}: <span class="secret-inline">${esc(inv.invite_token)}</span></span></div>`;
    } catch (e) { toast(e.message, 'error'); }
  });
  box.querySelectorAll('[data-mf-inv-revoke]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/family-admin/invites/${b.dataset.mfInvRevoke}/revoke`, { method: 'POST' }); reload(); }
    catch (e) { toast(e.message, 'error'); }
  }));
  box.querySelectorAll('[data-mf-consent-grant]').forEach((b) => b.addEventListener('click', async () => {
    const res = await openDialog({
      title: t('mf_grant'),
      bodyHtml: `<p class="muted">${esc(t('mf_consent_note'))}</p>
        <label>${esc(t('tab_residents'))} <select id="mf-cg-resident">${resOptions(b.dataset.mfInvitedFor || '')}</select></label>
        <label>${esc(t('mf_scope'))} <input id="mf-cg-scope" value="menus, guest meals, preferences, reservations"></label>
        <label>${esc(t('mf_notes'))} <textarea id="mf-cg-notes" rows="2" placeholder="e.g., signed consent form on file"></textarea></label>`,
      actions: [{ id: 'grant', label: t('mf_grant'), cls: 'primary' }, { id: 'cancel', label: t('cancel'), cls: '' }],
      onAction: async (id, card) => {
        if (id !== 'grant') return;
        try {
          await api('/family-admin/consents', { method: 'POST', body: { family_account_id: b.dataset.mfConsentGrant, resident_id: card.querySelector('#mf-cg-resident').value, scope: card.querySelector('#mf-cg-scope').value, notes: card.querySelector('#mf-cg-notes').value } });
        } catch (e) { toast(e.message, 'error'); return false; }
      },
    });
    if (res === 'grant') reload();
  }));
  box.querySelectorAll('[data-mf-consent-revoke]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await dlgConfirm(t('mf_revoke'), { title: t('mf_accounts'), danger: true, confirmLabel: t('mf_revoke') }))) return;
    try { await api(`/family-admin/consents/${b.dataset.mfConsentRevoke}/revoke`, { method: 'POST' }); reload(); }
    catch (e) { toast(e.message, 'error'); }
  }));
  box.querySelectorAll('[data-mf-deactivate]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/family-admin/accounts/${b.dataset.mfDeactivate}/deactivate`, { method: 'POST' }); reload(); }
    catch (e) { toast(e.message, 'error'); }
  }));
  const reviewPref = async (id, decision) => {
    const note = await dlgPrompt({ title: decision === 'approved' ? t('mf_approve') : t('mf_decline'), label: t('mf_review_note') });
    if (note === null) return;
    try { await api(`/family-admin/preferences/${id}/review`, { method: 'POST', body: { decision, note } }); reload(); }
    catch (e) { toast(e.message, 'error'); }
  };
  box.querySelectorAll('[data-mf-pref-ok]').forEach((b) => b.addEventListener('click', () => reviewPref(b.dataset.mfPrefOk, 'approved')));
  box.querySelectorAll('[data-mf-pref-no]').forEach((b) => b.addEventListener('click', () => reviewPref(b.dataset.mfPrefNo, 'declined')));
  const reviewGm = async (id, decision) => {
    const note = await dlgPrompt({ title: decision === 'approved' ? t('mf_approve') : t('mf_decline'), label: t('mf_review_note') });
    if (note === null) return;
    try { await api(`/family-admin/guest-meals/${id}/review`, { method: 'POST', body: { decision, note } }); reload(); }
    catch (e) { toast(e.message, 'error'); }
  };
  box.querySelectorAll('[data-mf-gm-ok]').forEach((b) => b.addEventListener('click', () => reviewGm(b.dataset.mfGmOk, 'approved')));
  box.querySelectorAll('[data-mf-gm-no]').forEach((b) => b.addEventListener('click', () => reviewGm(b.dataset.mfGmNo, 'declined')));
  box.querySelectorAll('[data-mf-gm-release]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await api(`/family-admin/guest-meals/${b.dataset.mfGmRelease}/release`, { method: 'POST', body: {} });
      toast(t('order_sent'));
      reload();
    } catch (e) {
      if (e.status === 422) {
        // The diet changed since booking: the releasing manager may
        // override with a reason (kept in the permanent log), like
        // every other release path — or leave the block standing.
        const reason = await dlgPrompt({ title: t('blocked_heading'), label: t('override_reason_label') });
        if (!reason) return;
        try {
          await api(`/family-admin/guest-meals/${b.dataset.mfGmRelease}/release`, { method: 'POST', body: { override: { reason } } });
          toast(t('override_sent'));
          reload();
        } catch (e2) { toast(e2.message, 'error'); }
      } else toast(e.message, 'error');
    }
  }));
  $('mf-res-btn').addEventListener('click', async () => {
    try {
      await api('/reservations', { method: 'POST', body: { resident_id: $('mf-res-resident').value, table_id: $('mf-res-table').value, service_date: $('mf-res-date').value, meal_period: $('mf-res-period').value, party_size: Number($('mf-res-size').value) || 2 } });
      $('mf-res-msg').textContent = t('fam_res_booked');
      loadResList();
    } catch (e) { $('mf-res-msg').textContent = e.status === 409 ? t('fam_res_conflict') : e.message; }
  });
  $('mf-ev-btn').addEventListener('click', async () => {
    try {
      await api('/events', { method: 'POST', body: { title: $('mf-ev-title').value, event_date: $('mf-ev-date').value, meal_period: $('mf-ev-period').value || null, venue: $('mf-ev-venue').value, note: $('mf-ev-note').value } });
      reload();
    } catch (e) { $('mf-ev-msg').textContent = e.message; }
  });
  box.querySelectorAll('[data-mf-ev-del]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/events/${b.dataset.mfEvDel}`, { method: 'DELETE' }); reload(); }
    catch (e) { toast(e.message, 'error'); }
  }));
}

// Wave 12 hotfix: these three run last, after every handler —
// sign-in, setup, and password reset included — has attached above.
// Each is guarded on its own, so a failure in one (a preference the
// browser refused, a translation hiccup) can never stop the others
// or leave a rendered page with dead buttons: the failure this
// hotfix closes.
try { applyLang(); } catch { /* screen chrome stays in the default language */ }
try { applyLargeText(); } catch { /* the stored preference applies on the next load */ }
try { boot(); } catch { /* the handlers above are attached; sign-in still works */ }
