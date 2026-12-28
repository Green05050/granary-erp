import { Hono } from 'hono';
import { currentUser } from './auth';
import { AppError } from './core/ctx';
import { AppEnv } from './http';
import { admin, rebuildDemo } from './routes/admin';
import { finance } from './routes/finance';
import { production } from './routes/production';
import { trading } from './routes/trading';
import { Env } from './db';

const app = new Hono<AppEnv>().basePath('/api');

app.onError((err, c) => {
  if (err instanceof AppError) return c.json({ error: err.message }, err.status as 400);
  const msg = String((err as Error).message ?? err);
  // Two people changed things at the same moment and this save lost the race (see Ctx.statements).
  // Nothing was written, so it is safe to repeat; the screens retry once by themselves.
  if (msg.includes('stale_read')) {
    return c.json({ error: 'Someone else saved a change at the same moment. Nothing was lost; try again.', retry: true }, 409);
  }
  if (msg.includes('UNIQUE constraint failed')) {
    const field = msg.match(/failed: \w+\.(\w+)/)?.[1] ?? 'value';
    return c.json({ error: `That ${field} is already in use.` }, 409);
  }
  if (msg.includes('FOREIGN KEY constraint failed')) {
    return c.json({ error: 'That refers to a record that does not exist. Reload the page and try again.' }, 400);
  }
  console.error(err);
  return c.json({ error: 'Something went wrong on the server. Check the Worker logs.' }, 500);
});

// These work without being signed in. Everything else needs a session.
const PUBLIC = new Set(['/api/bootstrap', '/api/setup', '/api/auth/login', '/api/auth/demo', '/api/auth/logout']);

app.use('*', async (c, next) => {
  const write = c.req.method !== 'GET' && c.req.method !== 'HEAD';
  // A browser sends Origin on cross-site requests. Refusing a foreign one stops another site
  // from using a signed-in user's cookie to change data (CSRF).
  const origin = c.req.header('origin');
  if (write && origin && new URL(origin).host !== c.req.header('host')) {
    return c.json({ error: 'That request came from another site.' }, 403);
  }
  c.set('user', await currentUser(c.env.DB, c.req.header('cookie')));
  if (!c.get('user') && !PUBLIC.has(c.req.path)) return c.json({ error: 'Sign in to continue.' }, 401);

  await next();

  // API replies hold business data: never cache them, never let a browser guess their type.
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'same-origin');

  // The audit trail: one line for each change that succeeded.
  const entry = c.get('audit');
  const user = c.get('user');
  if (entry && user && c.res.status < 400) {
    await c.env.DB.prepare('INSERT INTO activity (at, user_id, user_name, user_role, action, ref, link) VALUES (?,?,?,?,?,?,?)')
      .bind(new Date().toISOString(), user.id, user.name, user.role, entry.action, entry.ref, entry.link).run();
  }
});

app.route('/', admin);
app.route('/', trading);
app.route('/', production);
app.route('/', finance);
app.all('*', (c) => c.json({ error: 'Not found.' }, 404));

export default {
  fetch: app.fetch,
  /** Runs on the schedule in wrangler.jsonc: rebuilds the demo company each night so the public demo stays tidy. */
  async scheduled(_event: ScheduledController, env: Env) {
    await rebuildDemo(env.DB);
  },
};
