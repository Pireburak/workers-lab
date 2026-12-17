// The same scope and chain rules as workers/vault.ts, written for Serverless (no imports from outside tgcloud/).
import { sha256Hex } from './sha256.js';

export const RETENTION_SEC = 90 * 86_400;
export const TRANSFER_TTL_SEC = 24 * 3600;
export const GRANT_MIN = 5;
export const GRANT_MAX = 60;
export const ID_RE = /^E[0-9a-f]{10}$/;
export const SHA_RE = /^[0-9a-f]{64}$/;

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** IPv4 only on this side: lab VMs and authorised hosts. Returns the address as a number, or null. */
export function ipv4(s) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  if (p.some((x) => x > 255)) return null;
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

export function parseScope(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s.includes('/')) {
    const [base, lenText] = s.split('/');
    if (ipv4(base) === null || !/^\d{1,2}$/.test(lenText ?? '')) return null;
    const len = Number(lenText);
    if (len < 16 || len > 32) return null;
    return { entry: `${base}/${len}`, kind: 'cidr' };
  }
  if (ipv4(s) !== null) return { entry: `${s}/32`, kind: 'cidr' };
  return DOMAIN_RE.test(s) ? { entry: s, kind: 'domain' } : null;
}

export function parseTarget(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  return ipv4(s) !== null || DOMAIN_RE.test(s) ? s : null;
}

function inCidr(ip, cidr) {
  const [base, lenText] = cidr.split('/');
  const len = Number(lenText);
  const mask = len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0;
  return ((ipv4(ip) & mask) >>> 0) === ((ipv4(base) & mask) >>> 0);
}

/** Fail closed: empty scope or unreadable target is never in scope. */
export function inScope(target, entries) {
  if (!entries.length) return false;
  const t = parseTarget(target);
  if (!t) return false;
  if (ipv4(t) !== null) return entries.some((e) => e.kind === 'cidr' && inCidr(t, e.entry));
  return entries.some((e) => e.kind === 'domain' && (t === e.entry || t.endsWith(`.${e.entry}`)));
}

export const rowHash = (prev, r) => sha256Hex(`${prev}|${r.seq}|${r.ts}|${r.actor}|${r.action}|${r.detail}`);

export function verifyChain(rows, genesis) {
  let prev = genesis;
  let seq = 0;
  for (const r of rows) {
    seq += 1;
    if (r.seq !== seq || r.prevHash !== prev || r.rowHash !== rowHash(prev, r)) return { ok: false, brokenAt: r.seq };
    prev = r.rowHash;
  }
  return { ok: true };
}

const hexId = () => {
  let s = '';
  for (let i = 0; i < 10; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
};
export const newId = (prefix) => `${prefix}${hexId()}`;

export const cleanName = (n) => String(n ?? '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 80) || 'evidence.bin';
