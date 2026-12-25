'use strict';

const http = require('http');
const { createHash } = require('crypto');
const { startFake } = require('./fake-catalyst');
const { startBooks } = require('./fake-books');
const schema = require('./schema');

const PAGE_KEY = 'page-test-key';

// The real functions behind a local server, with fakes behind the real SDK and behind Books.
async function setup() {
  const fake = await startFake(schema);
  const books = await startBooks({ organizationId: '10234695' });
  const api = require('../functions/reminder_api');
  const server = http.createServer((req, res) => { Object.assign(req.headers, fake.catalystHeaders); api(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  let nextId = 0;
  return {
    fake, books, url,
    async call(method, path, body, key = PAGE_KEY) {
      const res = await fetch(url + path, { method, headers: key ? { 'x-api-key': key } : {}, body: body && (typeof body === 'string' ? body : JSON.stringify(body)) });
      const text = await res.text();
      return { status: res.status, headers: res.headers, body: res.headers.get('content-type').includes('json') ? JSON.parse(text) : text };
    },
    addInvoice(changes = {}) {
      const n = ++nextId;
      const customer = changes.customer_id || String(460000000026000 + n);
      books.contacts[customer] ??= { contact_id: customer, payment_reminder_enabled: true, unused_credits_receivable_amount: 0 };
      const invoice = {
        invoice_id: String(460000000028000 + n), invoice_number: `INV-${n}`, customer_id: customer, customer_name: `Example Company ${n}`,
        status: 'overdue', due_date: '2027-01-13', balance: 119.5, total: 200, currency_code: 'EUR', last_modified_time: '2027-01-02T10:00:00+0100',
        payment_expected_date: '', payment_reminder_enabled: true, contact_email: `billing${n}@example.com`, ...changes
      };
      books.invoices.push(invoice);
      return invoice;
    },
    reset(mode = 'approve') {
      for (const table of Object.values(fake.tables)) table.length = 0;
      fake.before = fake.after = books.before = books.after = null;
      books.invoices.length = books.sent.length = books.calls.length = 0;
      books.contacts = {};
      books.pageSize = 200;
      Object.assign(process.env, {
        PAGE_KEY_HASH: createHash('sha256').update(PAGE_KEY).digest('hex'), SEND_MODE: mode, BUSINESS_TIME_ZONE: 'Europe/Berlin',
        BOOKS_API_URL: books.url, BOOKS_ORGANIZATION_ID: '10234695', BOOKS_CONNECTION: 'none'
      });
    },
    stop() { fake.stop(); books.stop(); server.closeAllConnections(); server.close(); }
  };
}

module.exports = { setup };
