'use strict';

// The rules. Nothing here knows Catalyst.
//
// A reminder is one invoice and one step, for example 460000000028054-after_7. Its row in PaymentReminders is what
// people see. What counts is the row in ReminderClaims: whoever inserts it may send, and it can be there only once.
const { randomUUID } = require('crypto');
const { STEPS, amountText, writeMail } = require('./texts');

const DAY_MS = 24 * 60 * 60 * 1000;
const GRACE_DAYS = 3; // a step that could not run on its day is still sent on the next 3 days, then never
const QUIET_MS = 10 * 60 * 1000; // an invoice that changed this recently is left alone
const LOST_MS = 20 * 60 * 1000; // a send that has no result after this long is lost
const RUN_LIMIT_MS = 10 * 60 * 1000; // by default, Catalyst stops a job function after 15 minutes
const OPEN = ['sent', 'viewed', 'unpaid', 'partially_paid', 'overdue'];

// Which day is it for the business?
function dayIn(timeZone, ms) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ms);
  const get = (type) => parts.find((part) => part.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
const toMs = (day) => Date.parse(`${day}T00:00:00Z`);
const addDays = (day, days) => new Date(toMs(day) + days * DAY_MS).toISOString().slice(0, 10);

// The step whose time it is, or undefined. Only ever the latest one, so nobody gets two reminders at once.
function stepFor(dueDate, today, steps = STEPS) {
  const late = (toMs(today) - toMs(dueDate)) / DAY_MS;
  const step = steps.filter((s) => s.day <= late).at(-1);
  if (!step || late > step.day + GRACE_DAYS || (step.day < 0 && late > 0)) return undefined;
  return step;
}

const keyOf = (invoice, step) => `${invoice.id}-${step.name}`;
const shownOf = (invoice) => ({ amount: amountText(invoice.balance, invoice.currency), due: invoice.dueDate });

// Why this invoice gets no reminder, or null.
function invoiceProblem(invoice, step, today) {
  if (!OPEN.includes(invoice.status)) return `invoice_${invoice.status}`;
  if (!(invoice.balance > 0)) return 'nothing_to_pay';
  if (stepFor(invoice.dueDate, today)?.name !== step.name) return 'not_due';
  if (invoice.remindersOff) return 'stopped_in_books';
  if (invoice.expectedDate && invoice.expectedDate >= today) return 'payment_expected';
  return null;
}

async function customerProblem(customerId, { store, books }) {
  if (await store.isBlocked(customerId)) return 'do_not_remind';
  const customer = await books.getCustomer(customerId);
  if (customer.remindersOff) return 'stopped_in_books';
  if (customer.openCredit > 0) return 'open_credit';
  return null;
}

// Sends one reminder, if it is still right. shown is what the person saw before pressing Send.
// Returns { status, note }: sent, skipped, changed, later, already, failed, check, not_found or dry_run.
async function sendOne(key, { shown } = {}, deps) {
  const { store, books, settings, now } = deps;
  const row = await store.getReminder(key);
  const step = row && STEPS.find((s) => s.name === row.step);
  if (!step) return { status: 'not_found' };
  if (settings.mode === 'dry_run') return { status: 'dry_run' };
  const taken = await settle(row, deps);
  if (taken) return taken;

  const finish = async (status, note = '', changes = {}) => {
    await store.updateReminder(row.rowId, { status, note, now: now(), ...changes });
    return { status, note };
  };
  // The list can be hours old. Ask Books again, and send only what is right at this moment.
  const invoice = await books.getInvoice(row.invoiceId);
  const problem = invoiceProblem(invoice, step, dayIn(settings.timeZone, now())) || await customerProblem(invoice.customerId, deps);
  if (problem) return finish('skipped', problem);
  if (now() - invoice.modifiedAt < QUIET_MS) return { status: 'later', note: 'changed_just_now' };
  const fresh = shownOf(invoice);
  if (shown && (shown.amount !== fresh.amount || shown.due !== fresh.due)) {
    await store.updateReminder(row.rowId, { status: 'proposed', note: 'changed_in_books', now: now(), ...fresh });
    return { status: 'changed', ...fresh };
  }
  const to = await books.recipients(invoice.id);
  if (!to.length) return finish('failed', 'no_email_address');

  // From here on it is ours, or somebody else's.
  const claim = await store.claim(key, { token: randomUUID(), now: now() });
  if (!claim) return await settle(row, deps) || { status: 'already' };
  await store.updateReminder(row.rowId, { status: 'sending', note: '', now: now(), ...fresh });
  try {
    await books.remind(invoice.id, { to, ...writeMail(step, invoice) });
  } catch (err) {
    if (err.kind === 'stop' || err.kind === 'refused') {
      // Books did not send it, so it may be tried again.
      await finish('failed', err.reason);
      await store.dropClaim(claim);
      if (err.kind === 'stop') throw err;
      return { status: 'failed', note: err.reason };
    }
    // Nobody knows if it went out. A person has to look in Books. It is not sent again by itself.
    await store.endClaim(claim, 'check');
    return finish('check', err.reason || 'unknown_error');
  }
  await store.endClaim(claim, 'sent');
  return finish('sent');
}

// Takes the same claim as sending does, so a reminder is either sent or declined, never both.
async function decline(key, { store, now }) {
  const row = await store.getReminder(key);
  if (!row) return { status: 'not_found' };
  if (!await store.claim(key, { token: randomUUID(), now: now(), outcome: 'declined' })) {
    const taken = await settle(row, { store, now });
    return taken && taken.note === 'declined' ? { status: 'declined' } : { status: 'already' };
  }
  await store.updateReminder(row.rowId, { status: 'declined', note: '', now: now() });
  return { status: 'declined' };
}

// If this reminder was claimed before, bring its row up to date and say how it stands. Otherwise null.
async function settle(row, { store, now }) {
  const claim = await store.getClaim(row.key);
  if (!claim) return null;
  let status = claim.outcome;
  if (status === 'sending') {
    if (now() - claim.claimedAt < LOST_MS) return { status: 'already', note: 'sending' };
    status = 'check'; // the function died between the claim and the result
  }
  if (row.status !== status) await store.updateReminder(row.rowId, { status, note: status === 'check' ? 'no_result' : '', now: now() });
  return { status: 'already', note: status };
}

// The daily job: brings the list up to date, and sends if the mode is auto.
async function runDaily(deps) {
  const { store, books, settings, now, log } = deps;
  const startedAt = now();
  const today = dayIn(settings.timeZone, startedAt);
  const counts = { today, mode: settings.mode, due: 0, proposed: 0, skipped: 0, sent: 0, check: 0, failed: 0, complete: true };
  const seen = new Set();
  const customers = new Map(); // one question for each customer and run

  for (const step of STEPS) {
    const invoices = await books.invoicesDue(addDays(today, -step.day - GRACE_DAYS), addDays(today, -step.day));
    for (const listed of invoices) {
      if (invoiceProblem(listed, step, today)) continue;
      if (now() - startedAt >= RUN_LIMIT_MS) return { ...counts, complete: false };
      counts.due++;
      const key = keyOf(listed, step);
      seen.add(key);
      try {
        let row = await store.getReminder(key);
        if (row && ['sent', 'declined', 'check'].includes(row.status)) continue;
        const taken = row && await settle(row, deps);
        if (taken) { if (taken.note === 'check') counts.check++; continue; }
        // The list from Books does not have everything, so read the invoice itself.
        const invoice = await books.getInvoice(listed.id);
        if (!customers.has(invoice.customerId)) customers.set(invoice.customerId, await customerProblem(invoice.customerId, deps));
        const problem = invoiceProblem(invoice, step, today) || customers.get(invoice.customerId);
        const state = { status: problem ? 'skipped' : 'proposed', note: problem || '', now: now(), ...shownOf(invoice) };
        row = row || await store.addReminder({ key, step: step.name, invoice, ...state });
        if (row.status !== 'sent') await store.updateReminder(row.rowId, state);
        // Somebody may have sent or declined it while we were asking Books. Then the claim is right, and not what we just wrote.
        if (await settle({ ...row, status: state.status }, deps)) continue;
        if (problem) { counts.skipped++; continue; }
        counts.proposed++;
        if (settings.mode !== 'auto') continue;
        const { status } = await sendOne(key, {}, deps);
        if (status in counts) counts[status]++;
      } catch (err) {
        if (err.kind === 'stop') throw err;
        counts.failed++;
        log('Could not look after a reminder', key, err);
      }
    }
  }
  // What was on the list and is not due any more: paid, moved, or too old.
  for (const row of await store.openReminders()) {
    if (!seen.has(row.key) && !await settle(row, deps)) await store.updateReminder(row.rowId, { status: 'skipped', note: 'not_due', now: now() });
  }
  return counts;
}

module.exports = { runDaily, sendOne, decline, stepFor, dayIn, QUIET_MS, LOST_MS, GRACE_DAYS };
