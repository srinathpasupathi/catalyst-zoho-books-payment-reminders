'use strict';

// The three tables from the README.
module.exports = {
  PaymentReminders: {
    reminder_key: { max: 50, unique: true, mandatory: true },
    invoice_id: { max: 30, mandatory: true },
    step_name: { max: 20, mandatory: true },
    customer_id: { max: 30, mandatory: true },
    customer_name: { max: 100 },
    invoice_number: { max: 100 },
    due_date: { max: 10, mandatory: true },
    amount_text: { max: 40, mandatory: true },
    status: { max: 10, mandatory: true },
    note: { max: 60 },
    updated_at: { type: 'int', mandatory: true }
  },
  ReminderClaims: {
    claim_key: { max: 50, unique: true, mandatory: true },
    token: { max: 36, mandatory: true },
    claimed_at: { type: 'int', mandatory: true },
    outcome: { max: 10, mandatory: true }
  },
  NoReminders: {
    customer_id: { max: 30, unique: true, mandatory: true },
    added_at: { type: 'int', mandatory: true }
  }
};
