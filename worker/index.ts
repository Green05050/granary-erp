import { app } from './app';
import { Env } from './db';
import { rebuildDemo } from './routes/admin';

export default {
  fetch: app.fetch,
  /** Runs on the schedule in wrangler.jsonc: rebuilds the demo company each night so the public demo stays tidy. */
  async scheduled(_event: ScheduledController, env: Env) {
    await rebuildDemo(env.DB);
  },
};
