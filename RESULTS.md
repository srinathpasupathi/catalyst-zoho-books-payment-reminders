# Test results

Measured on 25 December 2026 in the Development environment of a Catalyst project, India data centre. These are observations from one day, not guarantees.

| | |
|---|---|
| Functions | `reminder_api` (Advanced I/O) and `reminder_job` (Job), `node24` |
| Packages | auth 1.0.1, connections 1.0.0, datastore 1.0.0 |
| Tables | As in the README. Every `App User` permission was cleared, and read back as empty on all three |
| Zoho Books | **Not used.** A test function stood in for it, with replies in the shapes of the public API reference. `BOOKS_CONNECTION` was `none` |
| Email | **None was sent.** The stand-in wrote down each reminder it was asked to send. "Sent" below means that |
| Data | Made up |

The stand-in could answer 401, 429 or 500, answer too late, drop the connection after it had taken the reminder, and show an invoice as paid or void only when it was read on its own. For some tests, a test-only function started the unchanged code of `shared/` several times inside one function, so that the calls really overlapped. Neither is in this repo.

## What the live tests changed

- **The job gave up at the first 429.** With 320 invoices, one 429 in the middle ended the whole run. The job now waits 20 seconds and asks again, up to three times. This is only for questions. A reminder is never repeated.
- **The list could show "proposed" for a reminder that was already sent.** This was possible if a person sent it while the job was asking Books about the same invoice. No second reminder went out, but the list was wrong until the next run.
- **The page could say "Not sent" after an error that came too late.** If saving failed after Books had taken the reminder, the page now says that it is not clear and asks to load the list again.
- **Marks that reverse the reading direction** in a name could change how the text beside it looks. They are now replaced by a space.

## One reminder for each invoice and step

| Test | Rounds | Result |
|---|---|---|
| 2 to 5 real jobs together, 3 open invoices, one paid and one voided after the list was read | 10 | 3 reminders in each round, none twice, none for the paid or voided invoice. All jobs ended with success |
| 2, 4 or 6 daily runs overlapping inside one function, 3 invoices | 10 | 3 reminders in each round, none twice |
| 20 sends of the same reminder together | 10 | 1 reminder in each round. The other 19 calls got `already` |
| 10 sends and 10 declines of the same reminder together | 30 | Either 1 reminder and `sent`, or no reminder and `declined`. Never both. Sending came first in 11 rounds, declining in 19 |

## When Books does not answer as expected

Sent through the API with `SEND_MODE=approve`:

| The stand-in, on sending | Answer | Sent again on a second try? |
|---|---|---|
| 401 or 429 | 502, `books_http_401` or `books_http_429`. Nothing was sent | Yes, and it went out once |
| 500, without taking the reminder | `check` | No |
| 500, after taking it | `check` | No |
| Connection dropped after taking it | `check` | No |
| Answer after 7 seconds | `check`, after about 5 seconds | No |

With three calls slowed by 4.5 seconds each (the invoice, its contacts and the reminder), one send took 14 seconds and ended as `sent`. When the invoice itself took 7 seconds, the call ended after about 5 seconds with 502 and nothing was sent.

The same with two real jobs and `SEND_MODE=auto`: three reminders with a lost answer or a 500 became `check`, and both jobs ended as failed, as intended. A later job sent none of them again. A job that got 401 for the list ended as failed and sent nothing.

## Rules

| Test | Result |
|---|---|
| No `SEND_MODE` set | `dry_run`. The job made the list and sent nothing. `POST /reminders/send` gave 409 and sent nothing |
| Paid or voided after the list was made | `skipped`, nothing sent |
| Open amount changed after the list was made | `changed` with the new amount, nothing sent |
| Invoice changed a moment ago | `later`, nothing sent |
| Customer on the do-not-remind list | `skipped`, from the page and in the daily job |
| Open credit, or reminders turned off for the customer, or an expected payment date | `skipped` |
| Amounts | `JPY 5,000`, `KWD 12.345`, `USD 1,234,567.80`, `INR 100,000.00`, with the value and currency code from the stand-in |
| Names with HTML, quotes, SQL, emoji and Chinese characters | Stored and shown as text. In the mail text, HTML is escaped |

**Today.** The clock was set for these runs:

| Time zone | Moment | Today |
|---|---|---|
| Asia/Kolkata | 2027-01-10 18:29:59 UTC | 2027-01-10 |
| Asia/Kolkata | 2027-01-10 18:30:00 UTC | 2027-01-11 |
| Pacific/Pago_Pago, UTC, Pacific/Kiritimati | 2027-01-10 10:30:00 UTC | 2027-01-09, 2027-01-10, 2027-01-11 |
| Europe/Berlin, the day the clocks change | 2027-03-27 23:00:00 UTC | 2027-03-28 |
| Europe/Berlin, the end of that day | 2027-03-28 22:00:00 UTC | 2027-03-29 |

The step for each invoice changed at the same second as the day.

## Many invoices, and the cron

- 320 invoices on two pages from the stand-in: one job from a job pool made 320 different rows in 4 minutes and 14 seconds. The API gave back all 320 in less than a second.
- A cron submitted the same job while that one was still running. It found the same invoices, and no row was double. The rows were deleted near the end of the cron's run to prepare the next test, so 6 lookups failed and its last count is not used here. The cron was deleted afterwards.

## The page and its key

| Test | Result |
|---|---|
| All four calls without a key, and with a wrong one | 401 |
| Body that is not JSON, wrong fields, SQL in the key | 400 |
| Body over 4 KB | 413 |
| Content-Security-Policy | Arrived with the hashes of the script and style in the page |
| Page on Catalyst at 375 pixels, without a key | Loads, no errors in the browser console |
| Page with a key | Clicked through on a local server with the fakes of this repo, at 375 and 1200 pixels: send, changed amount, decline, never remind. No sideways scrolling, and HTML in a name stayed text |

## Logs

The logs of both functions had counts, error codes and, for a failed lookup, the reminder key, which contains the invoice ID. No customer name, invoice number, email address, page key or token was in the lines that were read.
