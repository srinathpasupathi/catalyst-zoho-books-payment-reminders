'use strict';

// The only file that talks to Catalyst.
const { setTimeout: sleep } = require('timers/promises');
const { zcAuth } = require('@zcatalyst/auth');
const { Connections } = require('@zcatalyst/connections');
const { Datastore } = require('@zcatalyst/datastore');
const { OwnError } = require('./errors');

const REMINDERS = 'PaymentReminders';
const CLAIMS = 'ReminderClaims';
const BLOCKED = 'NoReminders';
const PAGE = 300; // by default, the most rows that one SELECT returns

// Everything that goes into a query passes one of these.
const checked = (pattern, what) => (value) => {
  if (!pattern.test(String(value))) throw new OwnError(`Unexpected ${what}`);
  return String(value);
};
const reminderKey = checked(/^\d{1,28}-\w{1,20}$/, 'reminder key');
const booksId = checked(/^\d{1,30}$/, 'Books ID');
const rowId = checked(/^\d{1,19}$/, 'ROWID');
const cut = (text, max) => text.slice(0, max).toWellFormed();

const isBusy = (err) => Boolean(err) && (Number(err.statusCode) === 429 || /TOO_MANY_REQUESTS/.test(String(err.code)));

// By default, Catalyst answers 429 when too many calls run at once. Such a call was not carried out, so it is safe to repeat.
async function patiently(call, tries = 4) {
  for (let n = 1; ; n++) {
    try { return await call(); } catch (err) {
      if (!isBusy(err) || n === tries) throw err;
      await sleep(100 * 2 ** n * (0.5 + Math.random()));
    }
  }
}

const COLUMNS = 'ROWID, reminder_key, invoice_id, step_name, customer_id, customer_name, invoice_number, due_date, amount_text, status, note, updated_at';
const toReminder = (row) => ({
  rowId: row.ROWID,
  key: row.reminder_key,
  invoiceId: row.invoice_id,
  step: row.step_name,
  customerId: row.customer_id,
  customer: row.customer_name,
  number: row.invoice_number,
  due: row.due_date,
  amount: row.amount_text,
  status: row.status,
  note: row.note || '',
  updatedAt: Number(row.updated_at) // numbers come back as strings
});

// source is the request of an Advanced I/O function, or the context of a job function.
async function openStore(source) {
  // Admin scope, because neither a job nor the holder of the page key is a signed-in Catalyst user.
  // Always pass the app to the service class, so calls run with the scope you chose.
  const app = await zcAuth.init(source, { scope: 'admin' });
  const db = new Datastore(app);
  const connections = new Connections(app);
  const select = async (table, sql) => (await patiently(() => db.executeZCQLQuery(sql))).map((row) => row[table]);
  const insert = (table, row) => patiently(() => db.table(table).insertRow(row));

  const store = {
    async getReminder(key) {
      const [row] = await select(REMINDERS, `SELECT ${COLUMNS} FROM ${REMINDERS} WHERE reminder_key = '${reminderKey(key)}'`);
      return row && toReminder(row);
    },

    // Returns the row with this key: the new one, or the one another job was faster with.
    async addReminder({ key, step, invoice, status, note, amount, due, now }) {
      const row = {
        reminder_key: reminderKey(key), invoice_id: invoice.id, step_name: step, customer_id: invoice.customerId,
        customer_name: cut(invoice.customerName, 100), invoice_number: cut(invoice.number, 100), due_date: due, amount_text: amount,
        status, note: cut(note, 60), updated_at: now
      };
      try {
        const { ROWID } = await insert(REMINDERS, row);
        return toReminder({ ...row, ROWID });
      } catch (err) {
        const found = await store.getReminder(key);
        if (!found) throw err;
        return found;
      }
    },

    updateReminder: (id, { status, note, amount, due, now }) => patiently(() => db.table(REMINDERS).updateRow({
      ROWID: rowId(id), status, note: cut(note, 60), updated_at: now, ...(amount && { amount_text: amount }), ...(due && { due_date: due })
    })),

    // What waits for somebody.
    async openReminders() {
      const found = [];
      for (const status of ['proposed', 'failed', 'sending']) {
        for (let after = '0'; ;) {
          // Goes on after the last ROWID and does not count rows, so that a new row cannot shift the pages.
          const page = await select(REMINDERS, `SELECT ${COLUMNS} FROM ${REMINDERS} WHERE status = '${status}' AND ROWID > ${rowId(after)} ` +
            `ORDER BY ROWID ASC LIMIT 1, ${PAGE}`);
          found.push(...page.map(toReminder));
          if (page.length < PAGE) break;
          after = page.at(-1).ROWID;
        }
      }
      return found;
    },

    async recentReminders() {
      return (await select(REMINDERS, `SELECT ${COLUMNS} FROM ${REMINDERS} WHERE ROWID > 0 ORDER BY updated_at DESC LIMIT 1, 100`)).map(toReminder);
    },

    // One winner for each reminder, however many try at once: claim_key is unique.
    // A conditional UPDATE is not a lock; use an insert into a unique column.
    async claim(key, { token, now, outcome = 'sending' }) {
      try {
        const { ROWID } = await insert(CLAIMS, { claim_key: reminderKey(key), token, claimed_at: now, outcome });
        return ROWID;
      } catch (err) {
        const claim = await store.getClaim(key);
        if (!claim) throw err;
        // Our own row: the insert went through, its answer got lost, and the SDK sent it again.
        return claim.token === token ? claim.rowId : null;
      }
    },
    async getClaim(key) {
      const [row] = await select(CLAIMS, `SELECT ROWID, token, claimed_at, outcome FROM ${CLAIMS} WHERE claim_key = '${reminderKey(key)}'`);
      return row && { rowId: row.ROWID, token: row.token, claimedAt: Number(row.claimed_at), outcome: row.outcome };
    },
    // Only the winner calls these two.
    endClaim: (id, outcome) => patiently(() => db.table(CLAIMS).updateRow({ ROWID: rowId(id), outcome })),
    async dropClaim(id) {
      try { await patiently(() => db.table(CLAIMS).deleteRow(rowId(id))); } catch (err) {
        if (!err || err.code !== 'INVALID_ID') throw err; // already gone: the SDK sent the call twice
      }
    },

    async isBlocked(customerId) {
      return (await select(BLOCKED, `SELECT ROWID FROM ${BLOCKED} WHERE customer_id = '${booksId(customerId)}'`)).length > 0;
    },
    async blockedCustomers() {
      return (await select(BLOCKED, `SELECT customer_id FROM ${BLOCKED} WHERE ROWID > 0 ORDER BY added_at DESC LIMIT 1, ${PAGE}`)).map((row) => row.customer_id);
    },
    async block(customerId, now) {
      try { await insert(BLOCKED, { customer_id: booksId(customerId), added_at: now }); } catch (err) {
        if (!await store.isBlocked(customerId)) throw err;
      }
    },
    async unblock(customerId) {
      const [row] = await select(BLOCKED, `SELECT ROWID FROM ${BLOCKED} WHERE customer_id = '${booksId(customerId)}'`);
      if (row) await patiently(() => db.table(BLOCKED).deleteRow(rowId(row.ROWID)));
    }
  };

  // The headers that carry the access token of a Catalyst connection. Ask for them in every run and store them nowhere.
  async function connectionHeaders(name) {
    if (name === 'none') return {}; // tests with a stand-in for Books
    const { headers } = await connections.getConnectionCredentials(name);
    if (!headers || !Object.keys(headers).length) throw new OwnError('The connection gave no headers');
    return headers;
  }

  return { store, connectionHeaders };
}

module.exports = { openStore, isBusy };
