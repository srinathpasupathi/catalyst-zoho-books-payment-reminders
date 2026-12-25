'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { setTimeout: sleep } = require('timers/promises');
const { inspect } = require('util');
const { setup } = require('./setup');
const { startBooks } = require('./fake-books');
const job = require('../functions/reminder_job');
const { openStore } = require('../functions/reminder_job/shared/store');
const { makeBooks } = require('../functions/reminder_job/shared/books');
const { readSettings } = require('../functions/reminder_job/shared/settings');
const { runDaily, sendOne, decline, stepFor, dayIn, QUIET_MS, LOST_MS, GRACE_DAYS } = require('../functions/reminder_job/shared/reminders');
const { STEPS, amountText, writeMail } = require('../functions/reminder_job/shared/texts');

let app, store, clock, logged;
before(async () => {
  console.log = () => {};
  console.error = (...args) => logged.push(args.map((arg) => inspect(arg, { depth: 9 })).join(' '));
  app = await setup();
  ({ store } = await openStore({ catalystHeaders: app.fake.catalystHeaders }));
});
after(() => app.stop());
beforeEach(() => {
  app.reset();
  logged = [];
  clock = Date.parse('2027-01-20T09:00:00Z'); // INV- with the usual due date is 7 days late
});

const deps = (mode = 'approve') => {
  process.env.SEND_MODE = mode;
  const settings = readSettings(process.env);
  return { store, settings, now: () => clock, log: (...args) => logged.push(inspect(args, { depth: 9 })), books: makeBooks({ settings, authHeaders: {}, sleep, gapMs: 0, timeoutMs: 1000 }) };
};
const rows = () => app.fake.tables.PaymentReminders;
const claims = () => app.fake.tables.ReminderClaims;
const statuses = () => rows().map((r) => (r.note ? `${r.status}: ${r.note}` : r.status));
const together = (count, work) => Promise.all(Array.from({ length: count }, work));
const keyOf = (invoice, step = 'after_7') => `${invoice.invoice_id}-${step}`;

test('each step has its day, runs up to 3 days late, and never two at once', () => {
  const at = (due) => stepFor(due, '2027-01-20')?.name;
  assert.equal(at('2027-01-24'), undefined);
  assert.equal(at('2027-01-23'), 'before_3');
  assert.equal(at('2027-01-20'), 'before_3');
  assert.equal(at('2027-01-19'), 'after_1');
  assert.equal(at('2027-01-16'), 'after_1');
  assert.equal(at('2027-01-15'), undefined);
  assert.equal(at('2027-01-13'), 'after_7');
  assert.equal(at('2027-01-09'), undefined);
  assert.equal(at('2026-12-30'), 'after_21');
  assert.equal(at('2026-12-20'), undefined);
  assert.ok(STEPS.every((s, i) => /^\w{1,20}$/.test(s.name) && (i === 0 || s.day > STEPS[i - 1].day)));
  // A text that says "is due" is never sent after the due date.
  assert.equal(stepFor('2027-01-19', '2027-01-20', [{ name: 'before_1', day: -1 }]), undefined);
  assert.equal(GRACE_DAYS, 3);
});

test('today is the day of the business, also around midnight and when the clocks change', () => {
  const ms = Date.parse('2027-01-19T23:30:00Z');
  assert.equal(dayIn('Europe/Berlin', ms), '2027-01-20');
  assert.equal(dayIn('America/New_York', ms), '2027-01-19');
  assert.equal(dayIn('Asia/Kolkata', Date.parse('2027-01-19T18:30:00Z')), '2027-01-20');
  assert.equal(stepFor('2027-03-27', '2027-03-28').name, 'after_1');
  assert.equal(stepFor('2027-03-28', '2027-03-29').name, 'after_1');
});

test('the dry run lists and sends nothing, also when somebody asks for it', async () => {
  const invoice = app.addInvoice();
  const counts = await runDaily(deps('dry_run'));
  assert.deepEqual([counts.proposed, counts.sent], [1, 0]);
  assert.deepEqual(statuses(), ['proposed']);
  assert.equal((await sendOne(keyOf(invoice), {}, deps('dry_run'))).status, 'dry_run');
  assert.equal(app.books.sent.length, 0);
  assert.ok(app.books.calls.every((c) => c.method === 'GET'));
});

test('without a setting it is a dry run, and a typing mistake stops the function', () => {
  const env = { ...process.env, SEND_MODE: undefined };
  assert.equal(readSettings(env).mode, 'dry_run');
  assert.throws(() => readSettings({ ...env, SEND_MODE: 'Auto' }));
  assert.throws(() => readSettings({ ...env, BUSINESS_TIME_ZONE: 'Berlin' }));
  assert.throws(() => readSettings({ ...env, BOOKS_CONNECTION: 'books' }), /not a Zoho API address/); // a token never goes there
  assert.throws(() => readSettings({ ...env, BOOKS_API_URL: 'https://www.zohoapis.eu' }));
  assert.equal(readSettings({ ...env, BOOKS_API_URL: 'https://www.zohoapis.eu/', BOOKS_CONNECTION: 'books' }).apiUrl, 'https://www.zohoapis.eu');
});

test('auto: every step sends its own text once, with the amount from Books', async () => {
  for (const due of ['2027-01-23', '2027-01-19', '2027-01-13', '2026-12-30']) app.addInvoice({ due_date: due, status: due > '2027-01-20' ? 'sent' : 'overdue' });
  const counts = await runDaily(deps('auto'));
  assert.deepEqual([counts.sent, counts.failed, counts.complete], [4, 0, true]);
  assert.equal(new Set(app.books.sent.map((mail) => mail.subject.replace(/INV-\d+/, ''))).size, 4);
  const mail = app.books.sent.find((m) => m.subject.startsWith('Reminder'));
  assert.match(mail.body, /EUR 119\.50\./);
  assert.match(mail.body, /13 January 2027/);
  assert.equal(mail.to_mail_ids.length, 1);
  assert.match(mail.to_mail_ids[0], /^billing/);
  // The next days: nothing new for the same step.
  for (let day = 0; day < 3; day++) { await runDaily(deps('auto')); clock += 86400000; }
  assert.equal(app.books.sent.filter((m) => m.subject === mail.subject).length, 1);
});

test('two jobs at the same moment, and 20 clicks: one reminder', async () => {
  for (let round = 0; round < 3; round++) {
    app.reset();
    const invoice = app.addInvoice();
    await runDaily(deps());
    // Hold the claims until all have read the invoice.
    let waiting = 0;
    app.fake.before = async (call) => {
      if (call.path !== '/table/ReminderClaims/row' || call.method !== 'POST') return;
      waiting++;
      while (waiting < 20) await sleep(2);
    };
    const outcomes = await together(20, () => sendOne(keyOf(invoice), {}, deps()));
    assert.equal(app.books.sent.length, 1);
    assert.equal(outcomes.filter((o) => o.status === 'sent').length, 1);
    assert.equal(outcomes.filter((o) => o.status === 'already').length, 19);
  }
  app.reset();
  for (let i = 0; i < 5; i++) app.addInvoice();
  await together(4, () => runDaily(deps('auto')));
  assert.equal(app.books.sent.length, 5);
  assert.equal(rows().length, 5);
});

test('paid, void, draft, nothing open or a promised date: no reminder in the list', async () => {
  app.addInvoice({ status: 'paid', balance: 0 });
  app.addInvoice({ status: 'void' });
  app.addInvoice({ status: 'draft' });
  app.addInvoice({ status: 'pending_approval' });
  app.addInvoice({ balance: 0 });
  app.addInvoice({ payment_expected_date: '2027-01-20' });
  const late = app.addInvoice({ payment_expected_date: '2027-01-19' });
  await runDaily(deps('auto'));
  assert.deepEqual(app.books.sent.map((m) => m.invoice), [late.invoice_number]);
});

test('what changed after the list was made is seen just before sending', async () => {
  const cases = [
    [{ status: 'paid', balance: 0 }, 'invoice_paid'], [{ status: 'void' }, 'invoice_void'], [{ balance: 0 }, 'nothing_to_pay'],
    [{ due_date: '2027-02-13', status: 'sent' }, 'not_due'], [{ payment_reminder_enabled: false }, 'stopped_in_books'], [{ payment_expected_date: '2027-01-25' }, 'payment_expected']
  ];
  for (const [change, note] of cases) {
    app.reset();
    const invoice = app.addInvoice();
    await runDaily(deps());
    Object.assign(invoice, change);
    assert.deepEqual(await sendOne(keyOf(invoice), {}, deps()), { status: 'skipped', note });
    assert.equal(app.books.sent.length + claims().length, 0);
  }
});

test('an invoice that changed a minute ago waits', async () => {
  const invoice = app.addInvoice();
  await runDaily(deps());
  invoice.last_modified_time = '2027-01-20T09:59:00+0100'; // one minute ago
  assert.deepEqual(await sendOne(keyOf(invoice), {}, deps()), { status: 'later', note: 'changed_just_now' });
  clock += QUIET_MS;
  assert.equal((await sendOne(keyOf(invoice), {}, deps())).status, 'sent');
});

test('part payment: the new open amount is shown first, and never sent unseen', async () => {
  const invoice = app.addInvoice();
  await runDaily(deps());
  const shown = { amount: 'EUR 119.50', due: '2027-01-13' };
  assert.equal(rows()[0].amount_text, shown.amount);
  invoice.balance = 19.5;
  invoice.status = 'partially_paid';
  assert.deepEqual(await sendOne(keyOf(invoice), { shown }, deps()), { status: 'changed', amount: 'EUR 19.50', due: '2027-01-13' });
  assert.equal(app.books.sent.length, 0);
  assert.equal((await sendOne(keyOf(invoice), { shown: { ...shown, amount: 'EUR 19.50' } }, deps())).status, 'sent');
  assert.match(app.books.sent[0].body, /EUR 19\.50/);
});

test('credit that is not applied yet, stopped customers and the list of exceptions: no reminder', async () => {
  const credit = app.addInvoice();
  const stopped = app.addInvoice();
  const listed = app.addInvoice();
  app.books.contacts[credit.customer_id].unused_credits_receivable_amount = 10;
  app.books.contacts[stopped.customer_id].payment_reminder_enabled = false;
  await store.block(listed.customer_id, clock);
  await store.block(listed.customer_id, clock);
  const counts = await runDaily(deps('auto'));
  assert.deepEqual([counts.skipped, counts.sent], [3, 0]);
  assert.deepEqual(statuses().sort(), ['skipped: do_not_remind', 'skipped: open_credit', 'skipped: stopped_in_books']);
  await store.unblock(listed.customer_id);
  await runDaily(deps());
  await store.block(listed.customer_id, clock); // after the list was made
  assert.equal((await sendOne(keyOf(listed), {}, deps())).note, 'do_not_remind');
  assert.equal(app.books.sent.length, 0);
});

test('amounts are shown as Books has them, in every currency', () => {
  assert.equal(amountText(1240.5, 'EUR'), 'EUR 1,240.50');
  assert.equal(amountText('1240.5', 'USD'), 'USD 1,240.50');
  assert.equal(amountText(5000, 'JPY'), 'JPY 5,000');
  assert.equal(amountText(12.345, 'KWD'), 'KWD 12.345');
  assert.equal(amountText(0.285, 'USD'), 'USD 0.285');
});

test('names cannot put HTML into the mail, or a line into the subject', () => {
  const mail = writeMail(STEPS[2], { customerName: '<b>A & "B"</b> {number}', number: 'X\r\nBcc: y', dueDate: '2027-01-13', balance: 1, currency: 'EUR' });
  assert.ok(!mail.body.includes('<b>') && mail.body.includes('&#60;b&#62;A &#38;'));
  assert.ok(!/[\r\n]/.test(mail.subject));
});

test('marks that turn the reading direction around do not reach the list', async () => {
  app.reset();
  app.addInvoice({ customer_name: 'Example\u202e Ltd\n', invoice_number: 'INV\u2066-1' });
  await runDaily(deps());
  assert.equal(rows()[0].customer_name, 'Example  Ltd');
  assert.equal(rows()[0].invoice_number, 'INV -1');
});

test('Books gives no clear answer: marked for a person, not sent again', async () => {
  const problems = [
    () => { app.books.after = (call) => (call.method === 'POST' ? 'drop' : null); },
    () => { app.books.before = (call) => (call.method === 'POST' ? [502, 'Bad gateway'] : null); },
    () => { app.books.before = (call) => (call.method === 'POST' ? [200, '<html>'] : null); }
  ];
  for (const problem of problems) {
    app.reset();
    const invoice = app.addInvoice();
    problem();
    const counts = await runDaily(deps('auto'));
    assert.equal(counts.check, 1);
    app.books.before = app.books.after = null;
    const before = app.books.sent.length;
    assert.deepEqual(await sendOne(keyOf(invoice), {}, deps()), { status: 'already', note: 'check' });
    await runDaily(deps('auto'));
    assert.equal(app.books.sent.length, before);
    assert.match(statuses()[0], /^check/);
  }
});

test('Books says no or is too busy: nothing was sent, so it may be tried again', async () => {
  for (const [status, kind] of [[400, 'failed'], [429, 'stop'], [401, 'stop']]) {
    app.reset();
    const invoice = app.addInvoice();
    await runDaily(deps());
    app.books.before = (call) => (call.method === 'POST' ? [status, { code: 45, message: 'no' }] : null);
    if (kind === 'stop') await assert.rejects(sendOne(keyOf(invoice), {}, deps()), { kind: 'stop' });
    else assert.equal((await sendOne(keyOf(invoice), {}, deps())).status, 'failed');
    assert.equal(claims().length, 0);
    app.books.before = null;
    assert.equal((await sendOne(keyOf(invoice), {}, deps())).status, 'sent');
  }
});

test('the job waits when Books is too busy to answer, but never repeats a reminder', async () => {
  app.reset();
  app.addInvoice();
  const waits = [];
  const patient = { ...deps('auto') };
  patient.books = makeBooks({ settings: patient.settings, authHeaders: {}, sleep: async (ms) => { waits.push(ms); }, gapMs: 0, busyWaitMs: 20000 });
  const refused = new Set();
  app.books.before = (call) => {
    const name = `${call.method} ${call.url.pathname}`;
    if (refused.has(name)) return null;
    refused.add(name);
    return [429, { code: 45, message: 'no' }];
  };
  await assert.rejects(runDaily(patient), { reason: 'books_http_429' }); // the POST
  assert.deepEqual(waits.filter((ms) => ms === 20000).length, 4);
  assert.equal(app.books.sent.length, 0);
  assert.equal(app.books.calls.filter((call) => call.method === 'POST').length, 1);
  app.books.before = () => [429, { code: 45 }];
  app.books.calls.length = 0;
  await assert.rejects(runDaily(patient), { reason: 'books_http_429' });
  assert.equal(app.books.calls.length, 3);
});

test('a function that died while sending: after 20 minutes a person has to look', async () => {
  const invoice = app.addInvoice();
  await runDaily(deps());
  await store.claim(keyOf(invoice), { token: 'dead', now: clock });
  assert.deepEqual(await sendOne(keyOf(invoice), {}, deps()), { status: 'already', note: 'sending' });
  clock += LOST_MS;
  assert.equal((await runDaily(deps('auto'))).check, 1);
  assert.deepEqual(statuses(), ['check: no_result']);
  assert.equal(app.books.sent.length, 0);
});

test('sending and declining at the same moment: one of them wins', async () => {
  for (let round = 0; round < 10; round++) {
    app.reset();
    const invoice = app.addInvoice();
    await runDaily(deps());
    let waiting = 0;
    app.fake.before = async (call) => {
      if (call.path !== '/table/ReminderClaims/row' || call.method !== 'POST') return;
      waiting++;
      while (waiting < 2) await sleep(2);
    };
    const [send, no] = await Promise.all([sendOne(keyOf(invoice), {}, deps()), decline(keyOf(invoice), deps())]);
    assert.equal(send.status === 'sent', no.status !== 'declined');
    assert.equal(app.books.sent.length, send.status === 'sent' ? 1 : 0);
  }
});

test('a reminder that a person sends while the job is asking Books stays sent in the list', async () => {
  app.reset();
  const invoice = app.addInvoice();
  await runDaily(deps());
  let once = false;
  app.books.before = async (call) => {
    if (once || !call.path.startsWith('/contacts/')) return null;
    once = true;
    assert.equal((await sendOne(keyOf(invoice), {}, deps())).status, 'sent');
    return null;
  };
  await runDaily(deps());
  assert.equal(app.books.sent.length, 1);
  assert.equal(rows()[0].status, 'sent');
});

test('a claim whose answer got lost still belongs to its writer', async () => {
  const invoice = app.addInvoice();
  await runDaily(deps());
  let drops = 0;
  app.fake.after = (call) => (call.path === '/table/ReminderClaims/row' && call.method === 'POST' && !drops++ ? 'drop' : null);
  assert.equal((await sendOne(keyOf(invoice), {}, deps())).status, 'sent');
  assert.equal(drops, 2);
});

test('proposals that are not due any more leave the list, declined ones stay declined', async () => {
  const paid = app.addInvoice();
  const declined = app.addInvoice();
  await runDaily(deps());
  await decline(keyOf(declined), deps());
  Object.assign(paid, { status: 'paid', balance: 0 });
  await runDaily(deps('auto'));
  assert.deepEqual(statuses(), ['skipped: not_due', 'declined']);
  assert.deepEqual(await sendOne(keyOf(declined), {}, deps()), { status: 'already', note: 'declined' });
  Object.assign(paid, { status: 'overdue', balance: 5 }); // the payment bounced
  await runDaily(deps());
  assert.deepEqual(statuses(), ['proposed', 'declined']);
  assert.equal(rows()[0].amount_text, 'EUR 5.00');
});

test('more than one page from Books, and an answer that is not as documented', async () => {
  app.books.pageSize = 2;
  for (let i = 0; i < 5; i++) app.addInvoice();
  assert.equal((await runDaily(deps())).proposed, 5);
  const [first, second] = app.books.invoices;
  delete first.last_modified_time;
  const counts = await runDaily(deps('auto'));
  assert.deepEqual([counts.sent, counts.failed], [4, 1]);
  delete second.balance;
  await assert.rejects(runDaily(deps()), /books_bad_answer/);
});

test('the job reads the token from the connection and ends as failed when a person has to look', async () => {
  const token = 'fake-books-token';
  const guarded = await startBooks({ token, organizationId: '10234695' });
  try {
    app.fake.connectionHeaders = { Authorization: `Zoho-oauthtoken ${token}` };
    const { connectionHeaders } = await openStore({ catalystHeaders: app.fake.catalystHeaders });
    const settings = { ...readSettings(process.env), apiUrl: guarded.url };
    const books = makeBooks({ settings, authHeaders: await connectionHeaders('books'), sleep, gapMs: 0 });
    assert.deepEqual(await books.invoicesDue('2027-01-01', '2027-01-02'), []);
    await assert.rejects(makeBooks({ settings, authHeaders: {}, sleep, gapMs: 0 }).invoicesDue('2027-01-01', '2027-01-02'), { kind: 'stop' });
  } finally { guarded.stop(); }
  const end = async () => {
    let closed;
    await job({}, { catalystHeaders: app.fake.catalystHeaders, closeWithSuccess: () => { closed = 'success'; }, closeWithFailure: () => { closed = 'failure'; } });
    return closed;
  };
  assert.equal(await end(), 'success');
  app.books.before = () => [500, 'x'];
  assert.equal(await end(), 'failure');
});

test('the page API: key, input, sending, declining, exceptions', async () => {
  const today = dayIn('Europe/Berlin', Date.now());
  const due = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86400000).toISOString().slice(0, 10);
  clock = Date.now();
  const old = '2026-01-02T10:00:00+0100';
  const [a, b, c] = [1, 2, 3].map(() => app.addInvoice({ due_date: due, last_modified_time: old }));
  await runDaily(deps());
  for (const key of [null, 'wrong']) {
    assert.equal((await app.call('GET', '/reminders', undefined, key)).status, 401);
    assert.equal((await app.call('POST', '/reminders/send', { key: keyOf(a) }, key)).status, 401);
  }
  const { body } = await app.call('GET', '/reminders');
  assert.deepEqual([body.mode, body.reminders.length, body.reminders[0].amount], ['approve', 3, 'EUR 119.50']);
  const shown = { amount: 'EUR 119.50', due };
  assert.equal((await app.call('POST', '/reminders/send', { key: keyOf(a) })).status, 400);
  assert.equal((await app.call('POST', '/reminders/send', { key: "1-x' OR", shown })).status, 400);
  assert.equal((await app.call('POST', '/reminders/send', { key: '1-after_7', shown })).status, 404);
  assert.equal((await app.call('POST', '/reminders/send', '{')).status, 400);
  assert.equal((await app.call('GET', '/reminders/send')).status, 405);
  assert.deepEqual((await app.call('POST', '/reminders/send', { key: keyOf(a), shown })).body, { status: 'sent', note: '' });
  assert.equal((await app.call('POST', '/reminders/decline', { key: keyOf(a) })).status, 409);
  assert.equal((await app.call('POST', '/reminders/decline', { key: keyOf(b) })).status, 200);
  assert.equal((await app.call('POST', '/reminders/send', { key: keyOf(b), shown })).body.note, 'declined');
  assert.equal((await app.call('POST', '/no-reminders', { customer_id: c.customer_id, blocked: true })).status, 200);
  assert.deepEqual((await app.call('GET', '/reminders')).body.no_reminders, [c.customer_id]);
  assert.equal((await app.call('POST', '/no-reminders', { customer_id: "1' OR", blocked: true })).status, 400);
  process.env.SEND_MODE = 'dry_run';
  assert.equal((await app.call('POST', '/reminders/send', { key: keyOf(c), shown })).status, 409);
  assert.equal(app.books.sent.length, 1);
  process.env.SEND_MODE = 'approve';
  await store.unblock(c.customer_id);
  app.books.before = () => [429, { code: 45 }];
  assert.equal((await app.call('POST', '/reminders/send', { key: keyOf(c), shown })).status, 502);
  app.fake.before = () => 'busy';
  assert.equal((await app.call('GET', '/reminders')).status, 503);
});

test('logs have no name, address, invoice number, key or token', async () => {
  app.addInvoice({ balance: 'x' });
  app.addInvoice();
  await assert.rejects(runDaily(deps('auto')));
  app.books.invoices.shift();
  app.books.before = (call) => (call.method === 'POST' ? [400, { code: 1, message: 'Example Company billing2@example.com' }] : null);
  await runDaily(deps('auto'));
  app.fake.before = () => 'drop';
  await app.call('GET', '/reminders');
  await job({}, { catalystHeaders: app.fake.catalystHeaders, closeWithSuccess() {}, closeWithFailure() {} });
  assert.ok(logged.length > 0);
  for (const secret of ['Example Company', '@example.com', 'INV-', 'page-test-key', 'fake-admin-token']) assert.ok(!logged.join('\n').includes(secret), secret);
});

test('both functions carry the same copy of shared/', () => {
  const root = path.join(__dirname, '..');
  for (const file of fs.readdirSync(path.join(root, 'shared'))) {
    const original = fs.readFileSync(path.join(root, 'shared', file), 'utf8');
    for (const fn of ['reminder_api', 'reminder_job']) {
      assert.equal(fs.readFileSync(path.join(root, 'functions', fn, 'shared', file), 'utf8'), original, `${fn}/${file}: run npm run sync`);
    }
  }
});
