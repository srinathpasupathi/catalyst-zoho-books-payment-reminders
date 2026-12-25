# Payment reminders for Zoho Books on Catalyst by Zoho

A daily job on Catalyst by Zoho that looks for open and overdue invoices in Zoho Books and prepares payment reminders, one for each invoice and step. By default it only makes a list. Nothing is sent until you turn that on.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

What it does:

- Reminds 3 days before the due date, and 1, 7 and 21 days after it, each time with a different text.
- Sends at most one reminder for each invoice and step, also when two jobs run at the same time.
- Reads the invoice again just before sending. If it was paid, voided or changed in the meantime, nothing is sent.
- Has a page behind a key, where a person looks at the list and sends or declines each reminder.
- Has a list of customers who never get a reminder.

**Not tested with Zoho Books.** No real Books organization or Catalyst connection was used, and no email was sent. See [Status](#status).

## Check first if you need this

**Zoho Books has automatic payment reminders of its own.** Its [help page](https://www.zoho.com/us/books/help/settings/reminders.html) describes reminders before and after the due date, with your own text for each, an expected payment date, and a way to stop them for one invoice. That needs no code, so start there.

Your own code can be worth it if you need something that page does not describe, for example:

- a person approves each reminder before it goes out
- customers with open credit are left out until somebody applies the credit
- a list of customers who are never reminded, kept outside Books
- your own rules, such as another text for large amounts, or a task for the sales team instead of a mail

Do not use both for the same invoices, or customers are reminded twice. Turn the automatic ones off in the settings of Books. Do not use "Stop Reminders" on the invoices for that, because this example respects it and leaves those invoices out.

## Status

Last checked on 25 December 2026.

- **Local:** 27 automated tests pass on Node 24. They run the real `@zcatalyst` packages over HTTP against a small fake of the Data Store and a small fake of Zoho Books.
- **Live on Catalyst, with a stand-in for Zoho Books:** both functions and the three tables ran in the Development environment of a Catalyst project. The calls to Books went to a separate test function that answers in the shapes of the public API reference and only writes down what it was asked to send. **No email was sent to anyone.** Jobs at the same time, sending and declining at the same time, lost answers, invoices paid in between, and 320 invoices at once are in [RESULTS.md](RESULTS.md).

Not tested:

- a real Zoho Books organization, and a real reminder mail
- the Catalyst connection that gets the Books token, and if the three scopes are enough
- if Books accepts an empty `cc_mail_ids`, marks the contacts with `selected` as its reference shows, and gives 200 invoices for `per_page=200`

The real service can behave differently from its reference. Start with a Books test organization and invoices to your own address.

## How it fits together

```
Cron, once a day --> Job function reminder_job --> Zoho Books: which invoices are due?
                          |
                          +--> Data Store: PaymentReminders (the list)
                          |
Person with the key --> Advanced I/O function reminder_api
                          |
                          +--> claim in ReminderClaims --> Zoho Books: send the reminder
```

`SEND_MODE` decides what happens with the list:

| `SEND_MODE` | The daily job | The page |
|---|---|---|
| `dry_run` (default) | Makes the list | Shows it, has no Send button |
| `approve` | Makes the list | A person presses Send for each reminder |
| `auto` | Makes the list and sends | Shows what happened |

The mail goes out through the [reminder call of Zoho Books](https://www.zoho.com/books/api/v3/invoices/), to the contacts that Books itself selects for this invoice. So the reminder also belongs to the invoice in Books.

## Who gets no reminder

Checked when the list is made, and again just before sending:

| `note` | Meaning |
|---|---|
| `invoice_paid`, `invoice_void`, `invoice_...` | The invoice is not open any more |
| `nothing_to_pay` | The open amount is 0 |
| `not_due` | The due date was moved, or the step is more than 3 days late |
| `payment_expected` | Books has an expected payment date that has not passed |
| `stopped_in_books` | Reminders are turned off in Books for this invoice or customer |
| `do_not_remind` | The customer is on your list |
| `open_credit` | The customer has credit in Books that is not applied to an invoice. Apply it first, then the open amount is right |
| `changed_just_now` | Somebody changed the invoice in the last 10 minutes. Try again later. The daily job does so the next day |

**Amounts.** The open amount is the `balance` from Books, in the currency of the invoice. The code never adds, converts or rounds an amount. If the amount or the due date is different from what the person saw on the page, nothing is sent and the page shows the new values.

**Today** is the date in `BUSINESS_TIME_ZONE`, not the date of the server.

**Missed days.** If the job did not run, a step is still sent up to 3 days later. If two steps have become due, only the later one is sent.

## Can a customer get the same reminder twice?

| Case | What stops it |
|---|---|
| Two jobs overlap, or two people press Send | The one that inserts the row into `ReminderClaims` sends. `claim_key` is unique and made from the invoice ID and the step |
| One person sends while another declines | Both need the same row, so only one of them gets it |
| Books sent the mail, but its answer got lost | The reminder becomes `check`. It is not sent again by itself |
| The function stops while sending | After 20 minutes the reminder becomes `check` |

A reminder with `check` needs a person. Look at the invoice in Books to see if the reminder went out. If it did not, delete the row in `ReminderClaims` and set `status` to `failed` in `PaymentReminders`. The job that puts it there ends as failed, so you can see it in the console.

These cases are **not** covered: reminders that Books or a person sends directly, and a step that you rename in `texts.js`, because its name is part of the key. Between the last look at the invoice and the mail there is still a second or two. A payment that arrives in that moment is not seen, so every text should have a sentence such as "If you have already paid, please ignore this message".

## Quickest way

Clone this repo, open it in Claude Code, Codex or Cursor, and paste the prompt from [PROMPT.md](PROMPT.md).

## Doing it yourself

You need a Catalyst project, a Zoho Books organization, Node 24 and the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

1. In the Catalyst console, open [Connections](https://docs.catalyst.zoho.com/en/cloud-scale/help/connections/introduction/) and create a connection to Zoho Books with these scopes:

   | Scope | Used for |
   |---|---|
   | `ZohoBooks.invoices.READ` | Reading invoices, and who gets the reminder |
   | `ZohoBooks.invoices.CREATE` | Sending the reminder. For a dry run you can leave it out |
   | `ZohoBooks.contacts.READ` | Open credit, and customers whose reminders are turned off |

2. In the console, open Data Store and create three tables. The names have to match exactly.

   `PaymentReminders`

   | Column | Type | Settings |
   |---|---|---|
   | `reminder_key` | Var Char, 50 | Is Mandatory, **Is Unique** |
   | `invoice_id` | Var Char, 30 | Is Mandatory |
   | `step_name` | Var Char, 20 | Is Mandatory |
   | `customer_id` | Var Char, 30 | Is Mandatory |
   | `customer_name` | Var Char, 100 | |
   | `invoice_number` | Var Char, 100 | |
   | `due_date` | Var Char, 10 | Is Mandatory |
   | `amount_text` | Var Char, 40 | Is Mandatory |
   | `status` | Var Char, 10 | Is Mandatory |
   | `note` | Var Char, 60 | |
   | `updated_at` | BigInt | Is Mandatory |

   `ReminderClaims`

   | Column | Type | Settings |
   |---|---|---|
   | `claim_key` | Var Char, 50 | Is Mandatory, **Is Unique** |
   | `token` | Var Char, 36 | Is Mandatory |
   | `claimed_at` | BigInt | Is Mandatory |
   | `outcome` | Var Char, 10 | Is Mandatory |

   `NoReminders`

   | Column | Type | Settings |
   |---|---|---|
   | `customer_id` | Var Char, 30 | Is Mandatory, **Is Unique** |
   | `added_at` | BigInt | Is Mandatory |

   If `claim_key` is not unique, a customer can get the same reminder twice. Give the App User role no permissions on these tables, because they contain names and amounts.

3. Link the folder to your project. Check afterwards that the content of `catalyst.json` is unchanged. The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```sh
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   ```

4. Install, test, and make a key for the page.

   ```sh
   npm run setup
   npm test
   npm run new-key
   ```

5. Copy the two configs and fill them in. Both copies are in `.gitignore`.

   ```sh
   cp functions/reminder_api/catalyst-config.example.json functions/reminder_api/catalyst-config.json
   cp functions/reminder_job/catalyst-config.example.json functions/reminder_job/catalyst-config.json
   ```

   | Variable | Meaning |
   |---|---|
   | `SEND_MODE` | `dry_run`, `approve` or `auto`. The same in both functions |
   | `BUSINESS_TIME_ZONE` | Such as `Europe/Berlin` |
   | `BOOKS_API_URL` | The [API address](https://www.zoho.com/books/api/v3/introduction/) of your data centre, such as `https://www.zohoapis.eu` |
   | `BOOKS_ORGANIZATION_ID` | From Zoho Books |
   | `BOOKS_CONNECTION` | The link name of the connection |
   | `PAGE_KEY_HASH` | Only in `reminder_api`. The hash from `npm run new-key`, not the key |

6. Change the texts and days in `shared/texts.js`, then run `npm run sync` and `npm test`.

7. Deploy.

   ```sh
   catalyst deploy --only functions:reminder_api,functions:reminder_job
   ```

   A deploy replaces the environment variables with the ones from `catalyst-config.json`.

8. In the console, open Job Scheduling. Use a [job pool](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/create-jobpool/) of type Function that you have, or create one. Then create a [pre-defined cron](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/submit-job-predefined-cron/) that submits a job for `reminder_job` once a day, in the morning of your business. It needs no parameters. Set retries to 0.

9. Open the URL of `reminder_api` and load the list with your key. Compare it with Books for a few days before you change `SEND_MODE`.

## API

The page uses the same API. Every call needs the key in the header `x-api-key`.

| Call | Body | Answer |
|---|---|---|
| `GET /reminders` | | The mode, the open reminders, the 100 that changed last, and the customers without reminders |
| `POST /reminders/send` | `{ "key": "...", "shown": { "amount": "EUR 119.50", "due": "2027-01-13" } }` | `status`: `sent`, `skipped`, `changed`, `later`, `already`, `failed` or `check` |
| `POST /reminders/decline` | `{ "key": "..." }` | `declined`, or 409 if it was sent already |
| `POST /no-reminders` | `{ "customer_id": "460000000026049", "blocked": true }` | Adds the customer to the list, or removes them with `false` |

```sh
curl YOUR_REMINDER_API_URL/reminders -H "x-api-key: YOUR_KEY"
```

`shown` is what the person saw. It keeps an old page from approving a new amount. A 502 with `books_http_401`, `books_http_403` or `books_http_429` means that Books did not accept the call, and no reminder went out.

## Good to know

- **Books calls.** Books allows [100 requests a minute](https://www.zoho.com/books/api/v3/introduction/) for each organization. The job waits 700 ms between two calls. If Books still answers 429, it waits 20 seconds and asks again, up to three times. A reminder itself is never repeated. It needs one call for each due invoice and one for each customer, and about five more for each reminder it sends.
- **Many invoices.** In the live test, a list of 320 invoices took a bit more than 4 minutes without sending. The job stops after 10 minutes, a value of this example, and ends as failed. The next run goes on, because a step can be up to 3 days late. With many invoices, run it more than once a day.
- **The key is shared.** Everybody who has it can see customer names and amounts and can send reminders. The app does not record who pressed the button. For a team, use [Catalyst Authentication](https://docs.catalyst.zoho.com/en/cloud-scale/help/authentication/introduction/) instead.
- **Personal data.** The list keeps customer names, invoice numbers and amounts. Email addresses are not stored. Decide how long you keep old rows. Deleting a row in `ReminderClaims` allows that reminder again.
- **The law.** What a reminder may say, and when, differs by country and customer. The texts are only examples.
- **Trying it without Books.** Set `BOOKS_CONNECTION` to `none` and `BOOKS_API_URL` to your own stand-in. Then no token is used. With a real connection, the code accepts only the API addresses of Zoho.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-zoho-crm-web-leads](https://github.com/srinathpasupathi/catalyst-zoho-crm-web-leads): send website forms to Zoho CRM as leads, without losing or doubling any
- [catalyst-zoho-desk-cliq-alerts](https://github.com/srinathpasupathi/catalyst-zoho-desk-cliq-alerts): alert a Zoho Cliq channel when a Zoho Desk ticket waits too long
- [catalyst-stripe-to-zoho-books](https://github.com/srinathpasupathi/catalyst-stripe-to-zoho-books): record Stripe payments and refunds once in Zoho Books
- [catalyst-crm-duplicate-phone-check](https://github.com/srinathpasupathi/catalyst-crm-duplicate-phone-check): find Zoho CRM records that share a phone number

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
