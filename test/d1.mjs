// node:sqlite-backed stand-in for a Cloudflare D1 binding (test only). Copy of ReelAutopilot/worker/test/d1.js,
// loading this site's worker/schema.sql + worker/mockup.sql.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKER = join(dirname(fileURLToPath(import.meta.url)), '..', 'worker');

function norm(v) {
  if (v === undefined) throw new Error('D1_TYPE_ERROR: undefined is not a supported bind value');
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}
const plain = (r) => (r ? { ...r } : null);

class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...a) { return new Stmt(this.db, this.sql, a.map(norm)); }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args).map(plain), success: true }; }
  async first(col) {
    const r = plain(this.db.prepare(this.sql).get(...this.args));
    return col ? (r ? r[col] : null) : r;
  }
  runSync() {
    const r = this.db.prepare(this.sql).run(...this.args);
    return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async run() { return this.runSync(); }
}

export function makeD1() {
  const db = new DatabaseSync(':memory:');
  for (const f of ['schema.sql', 'mockup.sql']) db.exec(readFileSync(join(WORKER, f), 'utf8'));
  return {
    prepare: (sql) => new Stmt(db, sql),
    async batch(stmts) {
      db.exec('BEGIN');
      try { const out = stmts.map((s) => s.runSync()); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    async exec(sql) { db.exec(sql); return { count: 1 }; },
  };
}
