'use strict';

const { OwnError } = require('./errors');

// The API hosts listed at https://www.zoho.com/books/api/v3/introduction/. The access token is only sent to one of these.
const HOSTS = ['com', 'eu', 'in', 'com.au', 'jp', 'ca', 'com.cn', 'sa', 'ae'].map((end) => `https://www.zohoapis.${end}`);

const MODES = ['dry_run', 'approve', 'auto'];

function readSettings(env) {
  const need = (name, pattern) => {
    const value = String(env[name] || '').trim();
    if (!pattern.test(value)) throw new OwnError(`${name} is missing or not valid`);
    return value;
  };
  const connection = need('BOOKS_CONNECTION', /^(?!replace-me$)[\w-]{1,100}$/);
  const apiUrl = need('BOOKS_API_URL', /^https?:\/\/[^?#\s]+$/).replace(/\/+$/, '');
  // "none" is for tests with a stand-in for Books. Then there is no token that could go to a wrong address.
  if (connection !== 'none' && !HOSTS.includes(apiUrl)) throw new OwnError('BOOKS_API_URL is not a Zoho API address');
  if (connection === 'none' && HOSTS.includes(apiUrl)) throw new OwnError('BOOKS_CONNECTION is missing');
  const timeZone = need('BUSINESS_TIME_ZONE', /^[A-Za-z0-9_+/-]+$/);
  try { new Intl.DateTimeFormat('en', { timeZone }); } catch { throw new OwnError('BUSINESS_TIME_ZONE is not a known time zone'); }
  // Without a setting nothing is sent. A typing mistake stops the function.
  const mode = String(env.SEND_MODE || 'dry_run').trim();
  if (!MODES.includes(mode)) throw new OwnError('SEND_MODE must be dry_run, approve or auto');
  return { apiUrl, connection, timeZone, mode, organizationId: need('BOOKS_ORGANIZATION_ID', /^\d{1,30}$/) };
}

module.exports = { readSettings };
