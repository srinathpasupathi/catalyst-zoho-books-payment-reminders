# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Payment reminders for open and overdue Zoho Books invoices on Catalyst by Zoho. Two Node functions, three Data Store tables, one connection, one cron.

## Layout

- `shared/texts.js`: the steps, their days and their texts. `shared/reminders.js`: the rules, without any Catalyst call.
- `shared/books.js`: all Zoho Books calls. `shared/store.js`: all Catalyst SDK calls. `shared/settings.js`: reads and checks the environment.
- `functions/reminder_job`: job function, runs once a day. `functions/reminder_api`: Advanced I/O function with the routes (`api.js`) and the page (`page.js`).
- `functions/*/shared`: copies of `shared/`. Never edit them. Edit `shared/` and run `npm run sync`. A test compares them.
- `test/fake-catalyst.js` and `test/fake-books.js`: local stand-ins. They know only what this repo uses. The fake of Books follows the public API reference, not the real service.

## Commands

- Install: `npm run setup` (Node 24)
- Test: `npm test`
- Deploy: `catalyst deploy --only functions:reminder_api,functions:reminder_job`. Ask the user first.

## Catalyst rules this code relies on

- `@zcatalyst/*` 1.x needs Node 22 or later. Keep the exact 1.x versions and the lockfiles.
- Always give the scope to `zcAuth.init`. In a job function pass `context`, in Advanced I/O pass `req`.
- Always pass the app to the service class, so calls run with the scope you chose.
- A conditional UPDATE is not a lock; use an insert into a unique column.
- The SDK can send a write again after a connection error, so `DUPLICATE_VALUE` can be about your own row. Read the row and compare `token`.
- By default, a SELECT returns at most 300 rows by default. `LIMIT` counts from 1. Go on after the last `ROWID`, not with an offset.
- Rows from ZCQL come back as `{ TableName: {...} }`. Numbers are strings.
- `INVALID_ID` can also mean that the table is missing.
- SDK errors are plain objects and can contain a raw reply. Log only code and status, as `describe()` does.
- A deploy replaces the environment variables.

## Do not change

- `dry_run` stays the default. Never set `approve` or `auto`, and never send a reminder, unless the user asks for it.
- Send only after the claim, and never repeat `books.remind()` after an unclear answer. It goes to `check`, for a person.
- Read the invoice from Books just before sending. The row in PaymentReminders is only what people see.
- Do not calculate, convert or round amounts. Show `balance` and `currency_code` as Books sends them.
- Do not rename a step that is in use, and do not remove the unique columns `reminder_key`, `claim_key` and `customer_id`.
- Never log names, addresses, invoice numbers, messages from Books, or tokens.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
