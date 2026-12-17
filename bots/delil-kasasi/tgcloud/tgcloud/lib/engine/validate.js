/** An error whose message is safe to show to the user. The router replies with it. */
export class UserError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UserError';
  }
}

export function requireText(raw, minLen = 1, maxLen = 500, label = 'Input') {
  const s = String(raw ?? '').trim();
  if (s.length < minLen || s.length > maxLen) {
    throw new UserError(`${label} must be ${minLen}–${maxLen} characters.`);
  }
  return s;
}

/** http(s) with a plain host name; no user info. A regex, because Serverless documents no URL class. */
export function requireUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?([/?#]\S*)?$/.test(s)) {
    throw new UserError('Send a http or https URL.');
  }
  return s;
}

export function requireInt(raw, min, max, label = 'Number') {
  const s = String(raw ?? '').trim();
  const n = Number(s);
  if (!s || !Number.isInteger(n) || n < min || n > max) {
    throw new UserError(`${label} must be an integer between ${min} and ${max}.`);
  }
  return n;
}
