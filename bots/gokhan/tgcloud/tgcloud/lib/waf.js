// The same wall as workers/waf.ts, written for Serverless (which can import nothing from outside tgcloud/).
// Rules are read top to bottom, the first terminal rule wins, and the list ends with its own block.
const SCANNER_UA = /sqlmap|nikto|nmap|masscan|zgrab|nuclei|gobuster|dirbuster|wpscan|hydra|acunetix/i;
const under = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);

export const RULES = [
  { id: 'malformed-path', description: 'Dots in a path that must not have any, NUL bytes or backslashes', action: 'block',
    when: (f) => /\.\.|%2e%2e|%00|\\|%5c/i.test(f.path) },
  { id: 'scanner-agent', description: 'Known scanner user agents are tagged in the log and then judged like everyone else', action: 'log',
    when: (f) => SCANNER_UA.test(f.userAgent) },
  { id: 'decoy-env', description: 'GET the fake .env', action: 'allow',
    when: (f) => ['GET', 'HEAD'].includes(f.method) && under(f.path, '/.env') },
  { id: 'decoy-login', description: 'GET or POST the fake WordPress login', action: 'allow',
    when: (f) => ['GET', 'HEAD', 'POST'].includes(f.method) && under(f.path, '/wp-login.php') },
  { id: 'decoy-config', description: 'GET the fake backup config', action: 'allow',
    when: (f) => ['GET', 'HEAD'].includes(f.method) && under(f.path, '/backup/config.json') },
  { id: 'canary-api', description: 'The API that the fake .env points to', action: 'allow',
    when: (f) => f.method === 'GET' && under(f.path, '/api/v1/ping') },
  { id: 'default-deny', description: 'Everything else is refused', action: 'block', when: () => true },
];

/** `logged` lists the `log` rules passed on the way; nothing matching at all is a block. */
export function judge(f) {
  const logged = [];
  for (const r of RULES) {
    if (!r.when(f)) continue;
    if (r.action === 'log') { logged.push(r.id); continue; }
    return { action: r.action, rule: r.id, logged };
  }
  return { action: 'block', rule: 'implicit-deny', logged };
}

/** Facts of an imagined request, or null when it cannot be read (fail closed). */
export function imagine(method, path, userAgent = '') {
  const m = String(method ?? '').toUpperCase();
  if (!/^(GET|HEAD|POST|PUT|DELETE|PATCH|OPTIONS)$/.test(m)) return null;
  const p = String(path ?? '');
  if (!p.startsWith('/') || p.length > 200 || /\s/.test(p)) return null;
  return { method: m, path: p, userAgent: String(userAgent) };
}
