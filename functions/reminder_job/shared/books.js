'use strict';

// All Zoho Books calls of this repo. Written from https://www.zoho.com/books/api/v3/invoices/ and /contacts/.
const { OwnError } = require('./errors');

// Books allows 100 requests a minute for each organization: https://www.zoho.com/books/api/v3/introduction/
const MIN_GAP_MS = 700;
const TIMEOUT_MS = 20 * 1000;
const MAX_PAGES = 50;
const BUSY_TRIES = 3; // how often a question is asked when Books answers 429. Sending is never repeated

// kind says what is known about the call:
//   stop     not carried out, and every other call would fail as well
//   refused  not carried out, Books said no to this one
//   unclear  no clear answer. Books may have done it
class BooksError extends OwnError {
  constructor(kind, reason) {
    super(reason);
    this.kind = kind;
    this.reason = reason;
  }
}

function makeBooks({ settings, authHeaders, fetch = globalThis.fetch, sleep, now = Date.now, gapMs = MIN_GAP_MS, timeoutMs = TIMEOUT_MS, busyWaitMs = 0 }) {
  let nextCallAt = 0;

  // busyWaitMs is for the daily job, which has time to wait. The page tells the person instead.
  async function call(method, path, options) {
    for (let n = 1; ; n++) {
      try { return await callOnce(method, path, options); } catch (err) {
        if (method !== 'GET' || !busyWaitMs || n === BUSY_TRIES || err.reason !== 'books_http_429') throw err;
        await sleep(busyWaitMs);
      }
    }
  }

  async function callOnce(method, path, { query = {}, body } = {}) {
    const wait = nextCallAt - now();
    if (wait > 0) await sleep(wait);
    nextCallAt = now() + gapMs;
    const url = new URL(`${settings.apiUrl}/books/v3${path}`);
    for (const [name, value] of Object.entries({ organization_id: settings.organizationId, ...query })) url.searchParams.set(name, value);
    let status;
    let text;
    try {
      const res = await fetch(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { ...authHeaders, ...(body && { 'content-type': 'application/json' }) },
        body: body && JSON.stringify(body)
      });
      status = res.status;
      text = await res.text();
    } catch {
      throw new BooksError('unclear', 'books_no_answer');
    }
    if ([401, 403, 429].includes(status)) throw new BooksError('stop', `books_http_${status}`);
    if (status === 408 || status >= 500) throw new BooksError('unclear', `books_http_${status}`);
    let json;
    try { json = JSON.parse(text); } catch { throw new BooksError('unclear', 'books_bad_answer'); }
    const code = json && Number.isInteger(json.code) ? json.code : 'none';
    // Only the code is kept. The message can contain names and invoice numbers.
    if (status >= 400 || (code !== 0 && code !== 'none')) throw new BooksError('refused', `books_refused_${status}_${code}`);
    if (code !== 0) throw new BooksError('unclear', 'books_bad_answer');
    return json;
  }

  // An answer that does not look as documented must not turn into a reminder.
  const unexpected = () => new BooksError('unclear', 'books_bad_answer');
  const must = (ok, value) => { if (!ok) throw unexpected(); return value; };
  const id = (value) => must(/^\d{1,30}$/.test(String(value)), String(value));
  const number = (value) => must(value !== '' && value !== null && Number.isFinite(Number(value)), Number(value));
  const day = (value) => must(/^\d{4}-\d{2}-\d{2}$/.test(value), value);
  // Line breaks, control characters and the marks that turn the reading direction around become a space: with them, a name
  // could change how the amount next to it looks.
  const text = (value) => {
    const clean = must(typeof value === 'string', value).replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim();
    return must(clean !== '', clean);
  };

  const toInvoice = (raw) => ({
    id: id(raw.invoice_id),
    number: text(raw.invoice_number),
    customerId: id(raw.customer_id),
    customerName: text(raw.customer_name),
    status: text(raw.status),
    dueDate: day(raw.due_date),
    // The open amount as Books knows it: payments and credits that are applied to the invoice are taken off already.
    balance: number(raw.balance),
    currency: must(/^[A-Z]{3}$/.test(raw.currency_code), raw.currency_code),
    expectedDate: /^\d{4}-\d{2}-\d{2}$/.test(raw.payment_expected_date) ? raw.payment_expected_date : null,
    remindersOff: raw.payment_reminder_enabled === false
  });

  return {
    // Every invoice that is due from one day to another, whatever its status.
    async invoicesDue(from, to) {
      const found = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const json = await call('GET', '/invoices', { query: { due_date_start: from, due_date_end: to, sort_column: 'due_date', page, per_page: 200 } });
        must(Array.isArray(json.invoices));
        found.push(...json.invoices.map(toInvoice));
        if (!(json.page_context && json.page_context.has_more_page)) return found;
      }
      throw unexpected();
    },

    async getInvoice(invoiceId) {
      const { invoice } = await call('GET', `/invoices/${id(invoiceId)}`);
      must(invoice && String(invoice.invoice_id) === String(invoiceId));
      // Books writes the zone as -0800. The standard form has a colon.
      const modifiedAt = Date.parse(String(invoice.last_modified_time).replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
      return { ...toInvoice(invoice), modifiedAt: must(Number.isFinite(modifiedAt), modifiedAt) };
    },

    async getCustomer(customerId) {
      const { contact } = await call('GET', `/contacts/${id(customerId)}`);
      must(contact);
      return { remindersOff: contact.payment_reminder_enabled === false, openCredit: number(contact.unused_credits_receivable_amount) };
    },

    // The addresses that Books itself would select for a reminder of this invoice.
    async recipients(invoiceId) {
      const { data } = await call('GET', `/invoices/${id(invoiceId)}/paymentreminder`);
      must(data && Array.isArray(data.to_contacts));
      return data.to_contacts.filter((contact) => contact.selected === true && contact.email).map((contact) => contact.email);
    },

    // Sends an email to the customer. Never repeat this call by yourself.
    async remind(invoiceId, { to, subject, body }) {
      await call('POST', `/invoices/${id(invoiceId)}/paymentreminder`, { body: { to_mail_ids: to, cc_mail_ids: [], subject, body } });
    }
  };
}

module.exports = { makeBooks, BooksError };
