// Writes the demo company to a SQLite file, for the analytics projects in /analytics.
//
//   npm run analytics:export                      three years of history ending 31 Dec 2026
//   npm run analytics:export -- --days 730 --today 2027-06-30
//
// It runs the same code that builds the demo inside the app (worker/seed.ts), against the same
// table definitions (migrations/*.sql), so the file has exactly the shape of the live database.
// Every figure in it is invented. Nothing here comes from a real business.
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { DEMO_COMPANY_NAME, buildCompany } from '../worker/seed';

// SQLite ships with Node 22. It is loaded this way because the script runner does not yet know the module by name.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const today = arg('today', '2026-12-31');
const days = Number(arg('days', '1095'));
const out = arg('out', 'analytics/data/granary.sqlite');

mkdirSync(dirname(out), { recursive: true });
rmSync(out, { force: true });
const db = new DatabaseSync(out);
for (const file of readdirSync('migrations').sort()) db.exec(readFileSync(`migrations/${file}`, 'utf8'));

const started = Date.now();
const ctx = buildCompany(
  { name: DEMO_COMPANY_NAME, currency: 'GBP', locale: 'en-GB', tax_name: 'VAT', tax_number: '', address: '', demo: true, service_level: 0.95, cover_days: 28, lock_date: '' },
  0.2, today, days,
);
db.exec('BEGIN');
for (const { sql, args } of ctx.statements()) db.prepare(sql).run(...(args as any[]));
db.exec('COMMIT');

const count = (table: string) => (db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n;
console.log(`${out}: ${days} days to ${today}, built in ${Date.now() - started} ms`);
for (const t of ['orders', 'invoices', 'invoice_lines', 'stock_moves', 'journal_lines', 'work_orders']) console.log(`  ${t.padEnd(14)} ${count(t)}`);
db.close();
