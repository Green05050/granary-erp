// Unit of work.
//
// Business operations never talk to the database directly. They read rows that were
// loaded up front, change them through a Ctx, and the Ctx turns the changes into SQL
// that is sent as one atomic batch. This keeps the business rules pure (easy to test,
// no database needed) and means a half-finished operation can never be saved.

export type Row = Record<string, any>;
export type Stmt = { sql: string; args: unknown[] };

export class AppError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);
export const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function addDays(date: string, days: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const PREFIX: Record<string, string> = {
  so: 'SO', po: 'PO', dn: 'DN', grn: 'GRN', inv: 'INV', bill: 'BILL',
  pay: 'PAY', wo: 'WO', je: 'JE', adj: 'ADJ', cn: 'CN', sc: 'SC',
};

const MAX_PARAMS = 90; // D1 allows 100 bound parameters per statement

export class Ctx {
  private inserts: { table: string; row: Row }[] = [];
  private fresh = new WeakSet<Row>();
  private patches = new Map<Row, { table: string; cols: Set<string> }>();
  private pre: Stmt[] = [];
  private seqDirty = false;

  constructor(
    /** role name -> account id */
    public roles: Record<string, string>,
    /** document counters, e.g. { so: 12, inv: 9 } */
    public seq: Record<string, number>,
    /** tax code id -> rate */
    public taxRates: Map<string, number>,
    /** every product, by id */
    public products: Map<string, Row>,
  ) {}

  role(name: string): string {
    const id = this.roles[name];
    if (!id) throw new AppError(`No account has the "${name}" role. Assign it in the chart of accounts.`);
    return id;
  }

  next(kind: string): string {
    this.seq[kind] = (this.seq[kind] ?? 0) + 1;
    this.seqDirty = true;
    return `${PREFIX[kind]}-${String(this.seq[kind]).padStart(5, '0')}`;
  }

  product(id: string): Row {
    const p = this.products.get(id);
    if (!p) throw new AppError('Product not found.', 404);
    return p;
  }

  taxRate(product: Row): number {
    return this.taxRates.get(product.tax_code_id) ?? 0;
  }

  /** Queue a new row. The object is kept by reference, so later update() calls change what gets saved. */
  insert<T extends Row>(table: string, row: T): T {
    this.inserts.push({ table, row });
    this.fresh.add(row);
    return row;
  }

  /** Change a row. New rows are just mutated; rows that came from the database get an UPDATE. */
  update<T extends Row>(table: string, row: T, patch: Partial<T>): T {
    Object.assign(row, patch);
    if (!this.fresh.has(row)) {
      let p = this.patches.get(row);
      if (!p) this.patches.set(row, (p = { table, cols: new Set() }));
      for (const k of Object.keys(patch)) p.cols.add(k);
    }
    return row;
  }

  /** Raw statement that runs before everything else (used for deletes). */
  raw(sql: string, ...args: unknown[]) {
    this.pre.push({ sql, args });
  }

  /** The SQL for everything queued so far: deletes, then multi-row inserts, then updates. */
  statements(): Stmt[] {
    const out: Stmt[] = [...this.pre];

    const byTable = new Map<string, Row[]>();
    for (const { table, row } of this.inserts) {
      if (!byTable.has(table)) byTable.set(table, []);
      byTable.get(table)!.push(row);
    }
    for (const [table, rows] of byTable) {
      const cols = Object.keys(rows[0]);
      const perStmt = Math.max(1, Math.floor(MAX_PARAMS / cols.length));
      const tuple = `(${cols.map(() => '?').join(',')})`;
      for (let i = 0; i < rows.length; i += perStmt) {
        const chunk = rows.slice(i, i + perStmt);
        out.push({
          sql: `INSERT INTO ${table} (${cols.join(',')}) VALUES ${chunk.map(() => tuple).join(',')}`,
          args: chunk.flatMap((r) => cols.map((c) => r[c] ?? null)),
        });
      }
    }

    for (const [row, { table, cols }] of this.patches) {
      const list = [...cols];
      out.push({
        sql: `UPDATE ${table} SET ${list.map((c) => `${c}=?`).join(',')} WHERE id=?`,
        args: [...list.map((c) => row[c] ?? null), row.id],
      });
    }

    if (this.seqDirty) {
      out.push({
        sql: `INSERT INTO settings (key, value) VALUES ('sequences', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
        args: [JSON.stringify(this.seq)],
      });
    }
    return out;
  }
}
