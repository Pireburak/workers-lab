/**
 * Gökhan's wall as code: pure functions, no bindings, so every rule can be tested without a Worker.
 * Rules are read top to bottom, the first terminal rule wins and the list ends with its own `block`.
 */
import { evaluate, sha256Hex, when, type FirewallRule, type RequestFacts, type Verdict } from '@workers-lab/engine';

/** Where the module's routes are mounted by the engine. Rules see the path without it. */
export const MOUNT = '/m/gokhan';

/** Decoy paths (relative to MOUNT). Nothing real lives here, so any visitor is a scanner or a person looking. */
export const DECOY_ENV = '/.env';
export const DECOY_LOGIN = '/wp-login.php';
export const DECOY_CONFIG = '/backup/config.json';
export const CANARY_API = '/api/v1/ping';
export const DECOYS = [DECOY_ENV, DECOY_LOGIN, DECOY_CONFIG] as const;

export const SCANNER_UA = /sqlmap|nikto|nmap|masscan|zgrab|nuclei|gobuster|dirbuster|wpscan|hydra|acunetix/i;

/** More hits than this in one hour is a spike, and the subscribed chats hear about it once. */
export const SPIKE_THRESHOLD = 60;
/** Above this many hits in an hour only the counter moves, so a flood cannot fill D1 (100,000 row writes a day). */
export const HITS_LOGGED_PER_HOUR = 200;
/** Per visitor and minute, on the decoys. */
export const VISITOR_LIMIT = 30;

export const RULES: readonly FirewallRule[] = [
  {
    id: 'malformed-path',
    description: 'Dots in a path that must not have any, NUL bytes or backslashes',
    action: 'block',
    when: (f) => /\.\.|%2e%2e|%00|\\|%5c/i.test(f.path),
  },
  {
    id: 'scanner-agent',
    description: 'Known scanner user agents are tagged in the log and then judged like everyone else',
    action: 'log',
    when: when.userAgent(SCANNER_UA),
  },
  {
    id: 'decoy-env',
    description: 'GET the fake .env',
    action: 'allow',
    when: when.all(when.method('GET', 'HEAD'), when.path(DECOY_ENV)),
  },
  {
    id: 'decoy-login',
    description: 'GET or POST the fake WordPress login',
    action: 'allow',
    when: when.all(when.method('GET', 'HEAD', 'POST'), when.path(DECOY_LOGIN)),
  },
  {
    id: 'decoy-config',
    description: 'GET the fake backup config',
    action: 'allow',
    when: when.all(when.method('GET', 'HEAD'), when.path(DECOY_CONFIG)),
  },
  {
    id: 'canary-api',
    description: 'The API that the fake .env points to: this is where a stolen token shows up',
    action: 'allow',
    when: when.all(when.method('GET'), when.path(CANARY_API)),
  },
  {
    id: 'default-deny',
    description: 'Everything else is refused',
    action: 'block',
    when: when.always(),
  },
];

/** Verdict for a request, on the path below MOUNT. */
export function judge(f: RequestFacts): Verdict {
  const path = f.path.startsWith(MOUNT) ? f.path.slice(MOUNT.length) || '/' : f.path;
  return evaluate(RULES, { ...f, path });
}

/** For /test: builds the facts of an imagined request. Refuses anything it cannot read (fail closed). */
export function imagine(method: string, path: string, userAgent = ''): RequestFacts | null {
  const m = method.toUpperCase();
  if (!/^(GET|HEAD|POST|PUT|DELETE|PATCH|OPTIONS)$/.test(m)) return null;
  if (!path.startsWith('/') || path.length > 200 || /\s/.test(path)) return null;
  return {
    ip: '', country: 'XX', asn: 0, colo: 'test', method: m, host: 'test', path,
    userAgent, tlsVersion: '', httpProtocol: '', botScore: null,
  };
}

// ---- honeytokens -------------------------------------------------------------------------------------

const TOKEN_RE = /^hk_[0-9a-f]{32}$/;

export const isTokenShape = (s: string) => TOKEN_RE.test(s);

/** A fresh token. It is shown once and only its hash is stored. */
export function newToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return `hk_${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

export const tokenHash = (token: string) => sha256Hex(`gokhan:token:${token}`);

/** sha256(day + ip) cut to 16 hex characters: tells visitors apart within a day and nothing more. */
export async function visitorHash(ip: string, nowSec: number): Promise<string> {
  const day = Math.floor(nowSec / 86_400);
  return (await sha256Hex(`gokhan:ip:${day}:${ip}`)).slice(0, 16);
}

/** Cuts a user agent down to something safe to store and print. */
export function cleanAgent(ua: string): string {
  return ua.replace(/[^\x20-\x7e]/g, '').slice(0, 60);
}

/** True only on the hit that crosses the line, so one spike sends one alert. */
export const crossesSpike = (hitsNow: number, threshold = SPIKE_THRESHOLD) => hitsNow === threshold;

// ---- what the decoys say -----------------------------------------------------------------------------

/** A believable .env whose "API key" is a honeytoken. Nothing in it is real. */
export function fakeEnv(token: string, origin: string): string {
  return [
    'APP_ENV=production',
    'APP_DEBUG=false',
    'DB_HOST=10.0.4.12',
    'DB_USER=app_rw',
    'DB_PASSWORD=Spring2026!deploy',
    `API_BASE=${origin}${MOUNT}/api/v1`,
    `API_KEY=${token}`,
    '',
  ].join('\n');
}

export function fakeConfig(token: string, origin: string): string {
  return JSON.stringify({ endpoint: `${origin}${MOUNT}/api/v1`, bearer: token, region: 'eu-west-1' }, null, 2);
}

export const FAKE_LOGIN_PAGE =
  '<!doctype html><html><head><meta charset="utf-8"><title>Log In</title></head><body>' +
  '<form method="post" action=""><label>Username <input name="log"></label>' +
  '<label>Password <input type="password" name="pwd"></label><button>Log In</button></form></body></html>';
