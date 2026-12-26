// Sign-in, sessions and role permissions.
//
// Passwords are hashed with PBKDF2 (Web Crypto, so it runs natively on Workers). A session is a random
// token kept in an HttpOnly cookie; the database stores only its SHA-256 hash.

import { AppError, Row, uid } from './core/ctx';
import { all, first } from './db';

export type Permission = 'sales' | 'purchasing' | 'stock' | 'finance' | 'admin';

/** What each role may change. Every signed-in user can read everything. */
export const ROLE_PERMISSIONS: Record<string, Permission[]> = {
  owner: ['sales', 'purchasing', 'stock', 'finance', 'admin'],
  manager: ['sales', 'purchasing', 'stock', 'finance'],
  sales: ['sales'],
  purchasing: ['purchasing'],
  warehouse: ['stock'],
  accounts: ['finance'],
  viewer: [],
};

export const ROLE_LABELS: Record<string, string> = {
  owner: 'Owner', manager: 'General manager', sales: 'Sales', purchasing: 'Purchasing',
  warehouse: 'Warehouse and production', accounts: 'Accounts', viewer: 'Read only',
};

const PERMISSION_LABELS: Record<Permission, string> = {
  sales: 'Sales', purchasing: 'Purchasing', stock: 'Warehouse and production', finance: 'Accounts', admin: 'Owner',
};

export type User = { id: string; email: string; name: string; role: string; is_demo: number; permissions: Permission[] };

const SESSION_DAYS = 7;
const COOKIE = 'granary_session';
const PBKDF2_ITERATIONS = 100_000; // the most Workers allows; stored in each hash so it can be raised later
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 10;

const enc = new TextEncoder();
const toB64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes as ArrayBuffer)));
const fromB64 = (text: string) => Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
const toHex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function pbkdf2(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations }, key, 256);
}

export function checkPassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < 10) throw new AppError('Passwords need at least 10 characters.');
  if (password.length > 200) throw new AppError('That password is too long.');
  return password;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toB64(salt)}$${toB64(await pbkdf2(password, salt, PBKDF2_ITERATIONS))}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const [scheme, iterations, salt, hash] = (stored ?? '').split('$');
  if (scheme !== 'pbkdf2' || !hash) return false;
  const a = new Uint8Array(await pbkdf2(password, fromB64(salt), Number(iterations)));
  const b = fromB64(hash);
  if (a.length !== b.length) return false;
  let diff = 0; // compare every byte so timing does not reveal how much matched
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const hashToken = async (token: string) => toHex(await crypto.subtle.digest('SHA-256', enc.encode(token)));

const toUser = (row: Row): User => ({
  id: row.id, email: row.email, name: row.name, role: row.role, is_demo: row.is_demo, permissions: ROLE_PERMISSIONS[row.role] ?? [],
});

function readCookie(header: string | null | undefined): string | null {
  for (const part of (header ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === COOKIE) return value.join('=') || null;
  }
  return null;
}

export async function currentUser(db: D1Database, cookieHeader: string | null | undefined): Promise<User | null> {
  const token = readCookie(cookieHeader);
  if (!token) return null;
  const row = await first(
    db,
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`,
    await hashToken(token), new Date().toISOString(),
  );
  return row ? toUser(row) : null;
}

/** Starts a session and returns the Set-Cookie header for it. */
export async function startSession(db: D1Database, userId: string, secure: boolean): Promise<string> {
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)).buffer);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now.toISOString()), // tidy up as we go
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?,?,?,?)')
      .bind(await hashToken(token), userId, expires.toISOString(), now.toISOString()),
  ]);
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86_400}${secure ? '; Secure' : ''}`;
}

export async function endSession(db: D1Database, cookieHeader: string | null | undefined, secure: boolean): Promise<string> {
  const token = readCookie(cookieHeader);
  if (token) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await hashToken(token)).run();
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

/** Checks an email and password. Five wrong passwords in a row lock the account for ten minutes. */
export async function login(db: D1Database, email: unknown, password: unknown): Promise<User> {
  const wrong = new AppError('That email and password do not match.', 401);
  if (typeof email !== 'string' || typeof password !== 'string') throw wrong;
  const row = await first(db, 'SELECT * FROM users WHERE email = ? AND active = 1 AND is_demo = 0', email.trim().toLowerCase());
  if (!row) {
    await hashPassword(password); // spend the same time whether or not the account exists
    throw wrong;
  }
  const now = new Date();
  if (row.locked_until && row.locked_until > now.toISOString()) {
    throw new AppError(`Too many wrong passwords. Try again in ${LOCK_MINUTES} minutes.`, 429);
  }
  if (!(await verifyPassword(password, row.password_hash))) {
    const failed = row.failed_logins + 1;
    const lock = failed >= MAX_FAILED_LOGINS ? new Date(now.getTime() + LOCK_MINUTES * 60_000).toISOString() : null;
    await db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?').bind(lock ? 0 : failed, lock, row.id).run();
    throw wrong;
  }
  if (row.failed_logins || row.locked_until) await db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?').bind(row.id).run();
  return toUser(row);
}

/** Throws unless the user holds at least one of the permissions. */
export function requirePermission(user: User | null | undefined, ...anyOf: Permission[]) {
  if (!user) throw new AppError('Sign in to continue.', 401);
  if (anyOf.some((p) => user.permissions.includes(p))) return;
  const needs = anyOf.map((p) => PERMISSION_LABELS[p]).join(' or ');
  throw new AppError(`Your role (${ROLE_LABELS[user.role]}) cannot do this. It needs ${needs}.`, 403);
}

// ---------- Users ----------

const DEMO_USERS: [role: string, name: string][] = [
  ['manager', 'Ellie Marsh'], ['sales', 'Nadia Rahman'], ['purchasing', 'Tom Ellery'],
  ['warehouse', 'Jo Baptiste'], ['accounts', 'Imran Seth'], ['viewer', 'Priya Dane'],
];

/** SQL to (re)create the demo sign-ins. They have no password; the sign-in page offers them as buttons. */
export function demoUserStatements(db: D1Database) {
  const now = new Date().toISOString();
  return DEMO_USERS.map(([role, name]) =>
    db.prepare('INSERT INTO users (id, email, name, role, password_hash, is_demo, created_at) VALUES (?,?,?,?,NULL,1,?)')
      .bind(uid(), `${name.split(' ')[0].toLowerCase()}@harbourlane.example`, name, role, now),
  );
}

export async function createUser(db: D1Database, input: { name: unknown; email: unknown; role: unknown; password: unknown }) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!name) throw new AppError('Name is required.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError('Enter a valid email address.');
  if (typeof input.role !== 'string' || !ROLE_PERMISSIONS[input.role]) throw new AppError('Choose a role.');
  const hash = await hashPassword(checkPassword(input.password));
  const id = uid();
  await db.prepare('INSERT INTO users (id, email, name, role, password_hash, created_at) VALUES (?,?,?,?,?,?)')
    .bind(id, email, name, input.role, hash, new Date().toISOString()).run();
  return id;
}

export const listUsers = (db: D1Database) =>
  all(db, `SELECT id, email, name, role, is_demo, active, created_at FROM users ORDER BY is_demo, CASE role WHEN 'owner' THEN 0 ELSE 1 END, name`);
