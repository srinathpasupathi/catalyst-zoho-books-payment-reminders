'use strict';

// A small local copy of the Zoho Books calls this repo makes, written from the public API reference:
// https://www.zoho.com/books/api/v3/invoices/ and /contacts/. It is a model of the documentation, not of the real service.
const http = require('http');

const OPEN = ['sent', 'viewed', 'unpaid', 'partially_paid', 'overdue'];

async function startBooks({ token, organizationId }) {
  const books = { invoices: [], contacts: {}, sent: [], calls: [], before: null, after: null, pageSize: 200 };
  const refuse = (status, code) => [status, { code, message: 'Refused by the fake for Example Person' }];

  function answer(method, url, headers, body) {
    if (token && headers.authorization !== `Zoho-oauthtoken ${token}`) return refuse(401, 57);
    if (url.searchParams.get('organization_id') !== organizationId) return refuse(400, 6041);
    const path = url.pathname.replace('/books/v3', '');
    if (path === '/invoices') {
      const from = url.searchParams.get('due_date_start');
      const to = url.searchParams.get('due_date_end');
      const page = Number(url.searchParams.get('page'));
      const all = books.invoices.filter((i) => i.due_date >= from && i.due_date <= to);
      const list = all.slice((page - 1) * books.pageSize, page * books.pageSize)
        .map(({ payment_reminder_enabled, contact_email, ...rest }) => rest); // the documented list does not have these
      return [200, { code: 0, invoices: list, page_context: { page, has_more_page: all.length > page * books.pageSize } }];
    }
    const [, contactId] = /^\/contacts\/(\d+)$/.exec(path) || [];
    if (contactId) return books.contacts[contactId] ? [200, { code: 0, contact: books.contacts[contactId] }] : refuse(404, 1002);
    const [, id, reminder] = /^\/invoices\/(\d+)(\/paymentreminder)?$/.exec(path) || [];
    const invoice = books.invoices.find((i) => i.invoice_id === id);
    if (!invoice) return refuse(404, 1002);
    if (!reminder) return [200, { code: 0, invoice }];
    if (method === 'GET') {
      return [200, { code: 0, data: { to_contacts: [{ email: invoice.contact_email, selected: true }, { email: 'other@example.com', selected: false }] } }];
    }
    if (!OPEN.includes(invoice.status)) return refuse(400, 4012);
    if (!Array.isArray(body.cc_mail_ids)) return refuse(400, 4);
    books.sent.push({ invoice: invoice.invoice_number, ...body });
    return [200, { code: 0, message: 'Your payment reminder has been sent.' }];
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const url = new URL(req.url, 'http://x');
    const call = { method: req.method, path: url.pathname.replace('/books/v3', ''), url };
    books.calls.push(call);
    let result = books.before && await books.before(call);
    result = Array.isArray(result) ? result : answer(req.method, url, req.headers, raw && JSON.parse(raw));
    if (books.after && await books.after(call) === 'drop') return req.socket.destroy();
    res.writeHead(result[0], { 'content-type': 'application/json' });
    res.end(typeof result[1] === 'string' ? result[1] : JSON.stringify(result[1]));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  books.url = `http://127.0.0.1:${server.address().port}`;
  books.stop = () => { server.closeAllConnections(); server.close(); };
  return books;
}

module.exports = { startBooks };
