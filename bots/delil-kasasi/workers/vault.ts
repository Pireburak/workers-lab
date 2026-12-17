/**
 * Delil Kasası: the pure parts (no bindings), so every rule can be tested without a Worker.
 * Scope matching, content hashing, the hash-chained audit log and signed reviewer links.
 */
import { hex, hmacSha256, inCidr, parseIp, safeEqual, sha256Hex } from '@workers-lab/engine';

export const MOUNT = '/m/delil-kasasi';
/** Telegram bots can download up to 20 MB; the vault keeps 5 MB per item. */
export const MAX_BYTES = 5 * 1024 * 1024;
/** Without an R2 bucket, evidence goes into D1, which keeps rows well under its 2 MB row limit. */
export const MAX_D1_BYTES = 512 * 1024;
export const RETENTION_DAYS = 90;
export const TRANSFER_TTL_SEC = 24 * 3600;
export const LINK_MIN_MINUTES = 5;
export const LINK_MAX_MINUTES = 60;
/** Signed ingest requests older or newer than this are refused (replay window). */
export const INGEST_SKEW_SEC = 300;
export const ACTIONS_PER_MINUTE = 20;

// ---- scope -------------------------------------------------------------------------------------------

export type ScopeEntry = { entry: string; kind: 'domain' | 'cidr' };

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Reads a scope entry. Too-wide ranges are refused: /16 at most for IPv4, /48 for IPv6. */
export function parseScope(raw: string): ScopeEntry | null {
  const s = raw.trim().toLowerCase();
  if (s.includes('/')) {
    const [base = '', lenText = ''] = s.split('/');
    const ip = parseIp(base);
    if (!ip || !/^\d{1,3}$/.test(lenText)) return null;
    const len = Number(lenText);
    const [min, max] = ip.v === 4 ? [16, 32] : [48, 128];
    if (len < min || len > max) return null;
    return { entry: `${base}/${len}`, kind: 'cidr' };
  }
  if (parseIp(s)) return { entry: `${s}/${parseIp(s)!.v === 4 ? 32 : 128}`, kind: 'cidr' };
  return DOMAIN_RE.test(s) ? { entry: s, kind: 'domain' } : null;
}

/** A target is a domain name or an IP address; anything else (URLs, ports, wildcards) is refused. */
export function parseTarget(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (parseIp(s)) return s;
  return DOMAIN_RE.test(s) ? s : null;
}

/** Fail closed: an empty scope or an unreadable target is never in scope. */
export function inScope(target: string, scope: readonly ScopeEntry[]): boolean {
  if (!scope.length) return false;
  const t = parseTarget(target);
  if (!t) return false;
  if (parseIp(t)) return scope.some((s) => s.kind === 'cidr' && inCidr(t, s.entry));
  return scope.some((s) => s.kind === 'domain' && (t === s.entry || t.endsWith(`.${s.entry}`)));
}

// ---- content -----------------------------------------------------------------------------------------

export async function sha256Bytes(data: ArrayBuffer | Uint8Array): Promise<string> {
  const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
  return hex(await crypto.subtle.digest('SHA-256', buf));
}

export function newId(prefix: string): string {
  const b = crypto.getRandomValues(new Uint8Array(5));
  return `${prefix}${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

export const ID_RE = /^E[0-9a-f]{10}$/;
export const SHA_RE = /^[0-9a-f]{64}$/;

/** A file name safe to store, print and send back in Content-Disposition. */
export function cleanName(name: string): string {
  const n = name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 80);
  return n || 'evidence.bin';
}

// ---- audit chain -------------------------------------------------------------------------------------

export interface AuditRow {
  seq: number;
  ts: number;
  actor: string;
  action: string;
  detail: string;
  prev_hash: string;
  row_hash: string;
}

/** Each row hashes the one before it; the first row hangs on the evidence's own SHA-256. */
export const rowHash = (prev: string, r: Pick<AuditRow, 'seq' | 'ts' | 'actor' | 'action' | 'detail'>) =>
  sha256Hex(`${prev}|${r.seq}|${r.ts}|${r.actor}|${r.action}|${r.detail}`);

/** Walks the chain. `brokenAt` is the first sequence number whose hash or link does not match. */
export async function verifyChain(rows: readonly AuditRow[], genesis: string): Promise<{ ok: boolean; brokenAt?: number }> {
  let prev = genesis;
  let seq = 0;
  for (const r of rows) {
    seq += 1;
    if (r.seq !== seq || r.prev_hash !== prev || r.row_hash !== (await rowHash(prev, r))) return { ok: false, brokenAt: r.seq };
    prev = r.row_hash;
  }
  return { ok: true };
}

// ---- signatures --------------------------------------------------------------------------------------

const sign = async (key: string, msg: string) => hex(await hmacSha256(key, msg));

export const linkSig = async (key: string, id: string, exp: number) => (await sign(key, `link:${id}:${exp}`)).slice(0, 32);

export async function checkLink(key: string | undefined, id: string, expText: string, sig: string, now: number): Promise<'ok' | 'expired' | 'bad'> {
  if (!key || !ID_RE.test(id) || !/^\d{10}$/.test(expText) || !/^[0-9a-f]{32}$/.test(sig)) return 'bad';
  const exp = Number(expText);
  if (!safeEqual(sig, await linkSig(key, id, exp))) return 'bad';
  return exp < now ? 'expired' : 'ok';
}

export const ingestMessage = (ts: string, target: string, name: string, sha: string) => `ingest\n${ts}\n${target}\n${name}\n${sha}`;

export async function checkIngest(
  key: string | undefined, h: { ts: string; target: string; name: string; sig: string }, sha: string, now: number,
): Promise<boolean> {
  if (!key || !/^\d{10}$/.test(h.ts) || !/^[0-9a-f]{64}$/.test(h.sig)) return false;
  if (Math.abs(now - Number(h.ts)) > INGEST_SKEW_SEC) return false;
  return safeEqual(h.sig, await sign(key, ingestMessage(h.ts, h.target, h.name, sha)));
}

/** Telegram HTML: nothing stored is trusted. */
export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
