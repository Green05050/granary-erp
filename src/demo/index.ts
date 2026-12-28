// The demo runs in the visitor's own browser. Each visitor gets a private copy of the demo company in an
// SQLite database on their device, and the same API code the Worker runs (worker/app.ts) answers from it.
// Nothing a visitor changes is sent to the server, so nobody else can see it.
//
// This file, the API code and SQLite are downloaded only when someone opens the demo.
import initSqlJs from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import { app } from '../../worker/app';
import { findDemoUser } from '../../worker/auth';
import { buildDemo } from '../../worker/routes/admin';
import { SqlDb, asD1 } from './d1';
import * as store from './store';

const files = import.meta.glob<string>('../../migrations/*.sql', { query: '?raw', import: 'default', eager: true });
const MIGRATIONS = Object.keys(files).sort().map((name) => files[name]);
const KEEP_DAYS = 7; // after this the copy is rebuilt, so that its dates stay close to today

let sqlite: ReturnType<typeof initSqlJs> | undefined;
let db: SqlDb | null = null;
let version = ''; // which saved copy `db` matches
let meta: store.Meta | null = null;
const d1 = asD1(() => db!);

/** One request at a time, across all of this browser's tabs, so two tabs cannot overwrite each other. */
const locked = <T,>(fn: () => Promise<T>): Promise<T> => (navigator.locks ? (navigator.locks.request('granary-demo', fn) as Promise<T>) : fn());

async function load(bytes?: Uint8Array) {
  sqlite ??= initSqlJs({ locateFile: () => wasmUrl });
  const SQL = await sqlite.catch((e) => {
    sqlite = undefined; // let the next click try again
    throw e;
  });
  db?.close();
  db = new SQL.Database(bytes);
  db.run('PRAGMA foreign_keys = ON');
}

async function save(built = meta!.built) {
  const bytes = db!.export();
  db!.run('PRAGMA foreign_keys = ON'); // exporting switches this off
  version = crypto.randomUUID();
  meta = { version, built, schema: MIGRATIONS.length };
  await store.write(meta, bytes);
}

async function build(settings: Record<string, unknown>) {
  await load();
  for (const sql of MIGRATIONS) db!.run(sql);
  await buildDemo(d1, settings);
  await save(Date.now());
}

const usable = (m: store.Meta | null) => !!m && m.schema === MIGRATIONS.length && Date.now() - m.built < KEEP_DAYS * 86_400_000;

/** Makes `db` match what is saved. False if there is no copy, or it is too old to use. */
async function open(): Promise<boolean> {
  const saved = (await store.readMeta()) ?? meta; // `meta` alone when the browser refuses to store anything
  if (!usable(saved)) return false;
  if (db && saved!.version === version) return true;
  const bytes = await store.readData();
  if (!bytes) return false;
  await load(bytes);
  version = saved!.version;
  meta = saved;
  return true;
}

/** Gets this visitor's copy ready, building it the first time. `settings` are the company's currency and tax name. */
export const start = (settings: Record<string, unknown>) => locked(async () => {
  if (!(await open())) await build(settings);
});

/** Throws this visitor's changes away and builds a fresh copy. */
export const startOver = () => locked(async () => {
  const current = (await open()) ? await d1.prepare("SELECT value FROM settings WHERE key='company'").first<{ value: string }>() : null;
  const { currency, locale, tax_name } = current ? JSON.parse(current.value) : ({} as Record<string, unknown>);
  await build({ currency, locale, tax_name });
});

/** Answers one API request from this visitor's copy. */
export const handle = (role: string, method: string, path: string, body?: unknown): Promise<Response> => locked(async () => {
  if (!(await open())) await build({});
  const request = new Request(`${location.origin}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const demoUser = await findDemoUser(d1, role);
  const response = await app.fetch(request, { DB: d1, demoUser: demoUser ?? undefined });
  if (method !== 'GET') await save();
  return response;
});
