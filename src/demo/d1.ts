// Makes an SQLite database held in memory look like Cloudflare D1, so the API code runs on it unchanged.
// Only the parts of D1 this app uses are here.

export type SqlDb = {
  run(sql: string): unknown;
  prepare(sql: string): { bind(args: unknown[]): boolean; step(): boolean; getAsObject(): Record<string, any>; free(): boolean };
  export(): Uint8Array;
  close(): void;
};

class Statement {
  constructor(private db: () => SqlDb, private sql: string, private args: unknown[] = []) {}

  bind(...args: unknown[]) {
    return new Statement(this.db, this.sql, args);
  }

  exec() {
    const stmt = this.db().prepare(this.sql);
    try {
      stmt.bind(this.args);
      const results: Record<string, any>[] = [];
      while (stmt.step()) results.push(stmt.getAsObject());
      return { results, success: true };
    } finally {
      stmt.free();
    }
  }

  async all() { return this.exec(); }
  async run() { return this.exec(); }
  async first() { return this.exec().results[0] ?? null; }
}

/** `db` is a function because the database behind it can be swapped, for example when another tab has saved. */
export function asD1(db: () => SqlDb): D1Database {
  return {
    prepare: (sql: string) => new Statement(db, sql),
    /** Like D1, a batch is one transaction: all of it lands or none of it does. */
    async batch(statements: Statement[]) {
      db().run('BEGIN');
      try {
        const results = statements.map((s) => s.exec());
        db().run('COMMIT');
        return results;
      } catch (e) {
        db().run('ROLLBACK');
        throw e;
      }
    },
  } as unknown as D1Database;
}
