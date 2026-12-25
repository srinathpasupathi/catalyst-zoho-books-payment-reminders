'use strict';

const { createHash, timingSafeEqual } = require('crypto');
const { setTimeout: sleep } = require('timers/promises');
const { makeBooks } = require('./shared/books');
const { readSettings } = require('./shared/settings');
const { openStore } = require('./shared/store');
const { sendOne, decline } = require('./shared/reminders');

const answer = (status, body, headers) => ({ status, body, headers });
const KEY = /^\d{1,28}-\w{1,20}$/;

function isAllowed(key, wanted) {
  if (!/^[0-9a-f]{64}$/.test(wanted || '')) throw new Error('PAGE_KEY_HASH is not set correctly');
  return typeof key === 'string' && timingSafeEqual(createHash('sha256').update(key).digest(), Buffer.from(wanted, 'hex'));
}

const routes = {
  'GET /reminders': async ({ settings, store }) => answer(200, {
    mode: settings.mode,
    reminders: [...new Map([...await store.openReminders(), ...await store.recentReminders()].map((r) => [r.key, r])).values()]
      .map(({ key, customerId, customer, number, step, due, amount, status, note }) => ({ key, customer_id: customerId, customer, number, step, due, amount, status, note })),
    no_reminders: await store.blockedCustomers()
  }),

  'POST /reminders/send': async ({ json, settings, store, connectionHeaders, now }) => {
    const { key, shown } = json;
    // Whoever sends has to say what they saw, so that nobody approves an amount that has changed since.
    if (!KEY.test(key) || !shown || typeof shown.amount !== 'string' || typeof shown.due !== 'string') return answer(400, { error: 'bad_input' });
    if (settings.mode === 'dry_run') return answer(409, { error: 'dry_run' });
    const books = makeBooks({ settings, authHeaders: await connectionHeaders(settings.connection), sleep, gapMs: 0, timeoutMs: 5000 });
    const outcome = await sendOne(key, { shown }, { store, books, settings, now });
    return outcome.status === 'not_found' ? answer(404, { error: 'not_found' }) : answer(200, outcome);
  },

  'POST /reminders/decline': async ({ json, store, now }) => {
    const { status } = KEY.test(json.key) ? await decline(json.key, { store, now }) : { status: 'not_found' };
    if (status === 'not_found') return answer(404, { error: 'not_found' });
    return status === 'declined' ? answer(200, { status }) : answer(409, { error: 'already_sent_or_sending' });
  },

  'POST /no-reminders': async ({ json, store, now }) => {
    if (!/^\d{1,30}$/.test(json.customer_id) || typeof json.blocked !== 'boolean') return answer(400, { error: 'bad_input' });
    if (json.blocked) await store.block(json.customer_id, now()); else await store.unblock(json.customer_id);
    return answer(200, { customer_id: String(json.customer_id), blocked: json.blocked });
  }
};

async function handle({ req, method, path, body, env, now }) {
  const known = Object.keys(routes).filter((route) => route.endsWith(` ${path}`));
  if (!known.length) return answer(404, { error: 'not_found' });
  if (!known.includes(`${method} ${path}`)) return answer(405, { error: 'method_not_allowed' }, { Allow: known[0].split(' ')[0] });
  if (!isAllowed(req.headers['x-api-key'], env.PAGE_KEY_HASH)) return answer(401, { error: 'wrong_key' });
  let json = {};
  if (method === 'POST') { try { json = JSON.parse(body) ?? {}; } catch { return answer(400, { error: 'not_json' }); } }
  return routes[`${method} ${path}`]({ json, settings: readSettings(env), now, ...await openStore(req) });
}

module.exports = { handle };
