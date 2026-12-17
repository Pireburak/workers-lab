// SQLite subset used by the lab's two examples. Identifiers are quoted, values bound.
import { DatabaseSync } from 'node:sqlite';

export let sql;
export function open(path) {
  sql = new DatabaseSync(path);
  sql.exec(
    'CREATE TABLE IF NOT EXISTS _local (bucket TEXT, k TEXT, value TEXT, expires INTEGER, PRIMARY KEY(bucket,k))',
  );
}
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
const column = (type) => (name) => ({
  name: quote(name),
  type,
  primaryKey() {
    this.type += ' PRIMARY KEY';
    return this;
  },
  notNull() {
    this.type += ' NOT NULL';
    return this;
  },
  unique() {
    this.type += ' UNIQUE';
    return this;
  },
  default(v) {
    this.type += ' DEFAULT ' + sql.prepare('SELECT quote(?) AS v').get(v).v;
    return this;
  },
});
export const integer = column('INTEGER');
export const real = column('REAL');
export const text = column('TEXT');
const id = Symbol('table');
export function table(name, fields) {
  const t = { ...fields, [id]: quote('bot_' + name) };
  const defs = Object.values(fields).map((c) => c.name + ' ' + c.type);
  sql.exec('CREATE TABLE IF NOT EXISTS ' + t[id] + ' (' + defs.join(',') + ') STRICT');
  return t;
}

const compare = (op) => (c, v) => [c.name + op + '?', v];
export const eq = compare('='),
  gt = compare('>'),
  lt = compare('<');
export const inArray = (c, vs) => [c.name + ' IN (' + vs.map(() => '?').join() + ')', ...vs];
export const asc = (c) => c.name + ' ASC';
export const desc = (c) => c.name + ' DESC';

function query(base) {
  let filter = ['1'],
    order = '',
    limit = -1;
  const execute = (method) => {
    const [condition, ...args] = filter;
    const suffix = method === 'run' ? '' : order + ' LIMIT ?';
    if (suffix) args.push(limit);
    return sql.prepare(base + ' WHERE ' + condition + suffix)[method](...args);
  };
  return {
    where(w) {
      filter = w;
      return this;
    },
    orderBy(o) {
      order = ' ORDER BY ' + o;
      return this;
    },
    limit(n) {
      limit = n;
      return this;
    },
    async all() {
      return execute('all').map((row) => ({ ...row }));
    },
    async get() {
      const row = execute('get');
      return row ? { ...row } : null;
    },
    async run() {
      return execute('run');
    },
  };
}

export const db = {
  async $count(t, where) {
    const q = query('SELECT count(*) AS n FROM ' + t[id]);
    if (where) q.where(where);
    return (await q.get()).n;
  },
  select: () => ({
    from(t) {
      const fields = Object.entries(t).map(([key, c]) => c.name + ' AS ' + quote(key));
      return query('SELECT ' + fields.join() + ' FROM ' + t[id]);
    },
  }),
  delete: (t) => query('DELETE FROM ' + t[id]),
  insert: (t) => ({
    values(rows) {
      let conflict = '',
        extra = [];
      return {
        onConflictDoUpdate({ target, set }) {
          conflict =
            ' ON CONFLICT (' +
            target.name +
            ') DO UPDATE SET ' +
            Object.keys(set)
              .map((k) => t[k].name + '=?')
              .join();
          extra = Object.values(set);
          return this;
        },
        async run() {
          for (const row of [rows].flat()) {
            const fields = Object.keys(row).map((k) => t[k].name);
            const stmt =
              'INSERT INTO ' +
              t[id] +
              ' (' +
              fields.join() +
              ') VALUES (' +
              fields.map(() => '?').join() +
              ')' +
              conflict;
            sql.prepare(stmt).run(...Object.values(row), ...extra);
          }
        },
      };
    },
  }),
};
