'use strict';

const { setTimeout: sleep } = require('timers/promises');
const { makeBooks } = require('./shared/books');
const { describe } = require('./shared/errors');
const { readSettings } = require('./shared/settings');
const { openStore } = require('./shared/store');
const { runDaily } = require('./shared/reminders');

module.exports = async (jobRequest, context) => {
  try {
    const settings = readSettings(process.env);
    const { store, connectionHeaders } = await openStore(context);
    const books = makeBooks({ settings, authHeaders: await connectionHeaders(settings.connection), sleep, busyWaitMs: 20 * 1000 });
    const log = (text, key, err) => console.error(text, key, describe(err));
    const counts = await runDaily({ store, books, settings, now: Date.now, log });
    console.log('Reminders', JSON.stringify(counts));
    // A failed job is easy to spot in the console, so what needs a person counts as a failure too.
    if (counts.complete && !counts.failed && !counts.check) context.closeWithSuccess(); else context.closeWithFailure();
  } catch (err) {
    console.error('Job failed', describe(err));
    context.closeWithFailure();
  }
};
