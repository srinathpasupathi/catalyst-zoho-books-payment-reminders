# Setup prompt

Open this folder in Claude Code, Codex or Cursor on a machine with Node 24 and the Catalyst CLI, and paste this:

```text
Set up these payment reminders in my own Catalyst by Zoho project. Read README.md and AGENTS.md first.

1. Check that Node is version 22 or later, that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run.
2. Read "Check first if you need this" in README.md with me. Ask what the automatic reminders of Zoho Books cannot do for me. If they are enough, say so and stop.
3. Show me my Catalyst projects and ask which one to use. Do not pick one yourself. Run catalyst init for it and keep the existing catalyst.json.
4. Guide me through the connection to Zoho Books in the console, with exactly the scopes from README.md. Suggest a Books test organization first.
5. Create the three tables exactly as in README.md. If you cannot create tables, give me the steps for the console and wait. Check with me that reminder_key, claim_key and customer_id in NoReminders are unique columns.
6. Ask me for the steps, the texts and the time zone of my business. Change shared/texts.js, run npm run sync, npm run setup and npm test. Stop if a test fails.
7. Copy both catalyst-config.example.json files to catalyst-config.json in the same folders. Leave SEND_MODE on dry_run. Tell me to run npm run new-key myself and to put the hash in. Do not ask me to paste a key or a token into this chat, and do not commit these files.
8. Tell me what will be deployed and where, and ask me before you run: catalyst deploy --only functions:reminder_api,functions:reminder_job
9. Guide me through the daily cron for reminder_job.
10. Open the list with me and compare it with Zoho Books. Do not change SEND_MODE before I say so. Before I do, remind me to turn off the automatic reminders in Books for the same invoices, and to try it with an invoice to my own address.
```
