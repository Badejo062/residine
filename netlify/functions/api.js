'use strict';
/**
 * ResiDine API — Netlify Function entry point.
 *
 * Production: uses the Supabase store when SUPABASE_URL and
 * SUPABASE_SERVICE_ROLE_KEY are set in the Netlify environment.
 * Local/demo: falls back to the in-memory store with DEMO seed data,
 * clearly labeled in the UI. The service-role key never reaches the
 * browser; every rule is enforced in lib/app.js.
 */
const { createApp } = require('../../lib/app');
const { createMemoryStore } = require('../../lib/store-memory');
const { buildSeed } = require('../../lib/seed');
const { createMailer } = require('../../lib/mailer');

let appPromise = null;

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      let store;
      if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
        const { createSupabaseStore } = require('../../lib/store-supabase');
        store = createSupabaseStore();
      } else {
        store = createMemoryStore(buildSeed());
      }
      // Wave 10: the mailer reads SMTP_* from the Netlify environment.
      // Unconfigured is a supported state — password resets then record
      // honestly that no email was sent (see lib/mailer.js).
      return createApp(store, { mailer: createMailer(process.env) });
    })();
  }
  return appPromise;
}

exports.handler = async (event) => {
  const app = await getApp();
  let body = {};
  if (event.body) {
    try { body = JSON.parse(event.body); } catch { body = {}; }
  }
  const path = event.path.replace(/^\/\.netlify\/functions\/api/, '/api');
  const query = event.rawQuery ? `?${event.rawQuery}` : '';
  const result = await app.handle({
    method: event.httpMethod,
    url: `${path}${query}`,
    headers: event.headers || {},
    body,
  });
  return {
    statusCode: result.status,
    headers: result.headers,
    body: JSON.stringify(result.body),
  };
};
