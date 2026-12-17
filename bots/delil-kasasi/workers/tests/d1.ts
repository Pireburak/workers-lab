/** A real SQLite database behind the D1 API, so the module's SQL (and the append-only trigger) is tested as written. */
// @ts-expect-error the root typecheck has no Node types; the test runner is Node
import { readdirSync, readFileSync } from 'node:fs';
// @ts-expect-error the root typecheck has no Node types; the test runner is Node
import { DatabaseSync } from 'node:sqlite';

type Row = Record<string, any>;
interface Sqlite {
  exec(sql: string): void;
  prepare(sql: string): { get(...p: unknown[]): Row | undefined; all(...p: unknown[]): Row[]; run(...p: unknown[]): { changes: number | bigint } };
}

const toSql = (v: unknown) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v === undefined ? null : v);

/** Tests run from the repository root. */
export function sqliteD1(migrationsDir: string) {
  const db: Sqlite = new DatabaseSync(':memory:');
  for (const f of (readdirSync(migrationsDir) as string[]).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(`${migrationsDir}/${f}`, 'utf8') as string);
  }
  const prepare = (sql: string) => {
    let binds: unknown[] = [];
    const stmt = {
      bind(...b: unknown[]) { binds = b.map(toSql); return stmt; },
      async first<T>() { return (db.prepare(sql).get(...(binds as never[])) ?? null) as T | null; },
      async all<T>() { return { results: db.prepare(sql).all(...(binds as never[])) as T[] }; },
      async run() { const r = db.prepare(sql).run(...(binds as never[])); return { meta: { changes: Number(r.changes) } }; },
    };
    return stmt;
  };
  return {
    raw: db,
    prepare,
    async batch(stmts: { run: () => Promise<{ meta: { changes: number } }> }[]) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

/** R2 stand-in: enough of get/put/delete for the vault. */
export function memoryR2() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key: string, value: ArrayBuffer) { objects.set(key, new Uint8Array(value.slice(0))); return {}; },
    async get(key: string) {
      const v = objects.get(key);
      return v ? { arrayBuffer: async () => v.slice().buffer } : null;
    },
    async delete(key: string) { objects.delete(key); },
  };
}
