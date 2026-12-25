'use strict';

// When to remind, and with which words. This is the file to change for your business.
//
// name: up to 20 letters, digits and _. Do not rename a step in use: the name is part of what makes a reminder unique.
// day:  days after the due date. -3 is three days before. Keep the steps in this order.
// {customer}, {number}, {due} and {amount} are filled in. The text goes out as HTML, one paragraph for each line.
const LOCALE = 'en-GB';

const STEPS = [
  {
    name: 'before_3', day: -3,
    subject: 'Invoice {number} is due on {due}',
    lines: ['Dear {customer},', 'This is a friendly note that invoice {number} is due on {due}. The open amount is {amount}.',
      'If you have already paid, please ignore this message.']
  },
  {
    name: 'after_1', day: 1,
    subject: 'Invoice {number} was due on {due}',
    lines: ['Dear {customer},', 'Invoice {number} was due on {due}, and {amount} is still open. Perhaps it was overlooked.',
      'If you have already paid, please ignore this message.']
  },
  {
    name: 'after_7', day: 7,
    subject: 'Reminder: invoice {number} is overdue',
    lines: ['Dear {customer},', 'We have not yet received your payment for invoice {number}, which was due on {due}. The open amount is {amount}.',
      'Please pay it in the next days, or tell us if something is wrong with the invoice.']
  },
  {
    name: 'after_21', day: 21,
    subject: 'Second reminder: invoice {number} is overdue',
    lines: ['Dear {customer},', 'Invoice {number} was due on {due}. {amount} is still open, and we have already written to you about it.',
      'Please pay it now, or call us so that we can find a solution.']
  }
];

const escape = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Only shows the number from Books. Nothing is rounded: all decimals that Books sends are kept.
function amountText(amount, currency) {
  const decimals = (String(amount).split('.')[1] || '').length;
  const format = (options) => new Intl.NumberFormat(LOCALE, { style: 'currency', currency, currencyDisplay: 'code', ...options });
  const usual = format().resolvedOptions().maximumFractionDigits;
  return format({ maximumFractionDigits: Math.max(usual, decimals) }).format(amount).replace(/\s/g, ' ');
}

const dayText = (day) => new Intl.DateTimeFormat(LOCALE, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));

function writeMail(step, invoice) {
  const values = { customer: invoice.customerName, number: invoice.number, due: dayText(invoice.dueDate), amount: amountText(invoice.balance, invoice.currency) };
  const fill = (text) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]);
  return {
    subject: fill(step.subject).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' '),
    body: step.lines.map((line) => `<p>${escape(fill(line))}</p>`).join('\n')
  };
}

module.exports = { STEPS, amountText, writeMail };
