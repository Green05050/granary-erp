// CRM: enquiries, the pipeline, follow-ups, and the step from a won deal to a sales order.
import { Hono } from 'hono';
import { Row } from '../core/ctx';
import { AppError } from '../core/ctx';
import { CHANCE, LOST_REASONS, SOURCES, createDeal, loseDeal, pipelineSummary, quoteDeal, recordContact, reopenDeal, winDeal } from '../core/crm';
import { all, clip, commit, dateOr, first, loadCtx, mustFind, need, today } from '../db';
import { AppEnv, Ctxt, audit, body, can, int } from '../http';

export const crm = new Hono<AppEnv>();

const me = (c: Ctxt) => c.get('user')!.name;
// While a quote is live its total is the value of the deal, even if someone has edited the quote since.
const DEALS = `SELECT d.*, COALESCE(o.subtotal, d.value) value, o.number order_number, o.status order_status
  FROM deals d LEFT JOIN orders o ON o.id = d.order_id`;

const oneOf = (v: unknown, list: string[], label: string) => {
  if (typeof v !== 'string' || !list.includes(v)) throw new AppError(`Choose ${label}.`);
  return v;
};
const nextStep = (b: Row) => ({ next_step: clip(b.next_step, 'Next step', 200), next_date: b.next_date ? dateOr(b.next_date) : null });

async function dealFields(db: D1Database, b: Row) {
  const partner = b.partner_id ? await mustFind(db, "SELECT * FROM partners WHERE id = ? AND kind = 'customer'", String(b.partner_id), 'Customer') : null;
  return {
    title: need(b.title, 'What they want', 160),
    partner_id: partner?.id ?? null,
    company: partner?.name ?? need(b.company, 'Business name', 120),
    contact: clip(b.contact || partner?.contact, 'Contact', 120), email: clip(b.email || partner?.email, 'Email', 200),
    phone: clip(b.phone || partner?.phone, 'Phone', 40), city: clip(b.city || partner?.city, 'Town', 80),
    source: oneOf(b.source, SOURCES, 'how they found you'), value: Math.max(0, int(b.value || 0, 'Estimated value')),
    notes: clip(b.notes, 'Notes', 1000), ...nextStep(b),
  };
}

crm.get('/deals', async (c) => {
  const rows = await all(c.env.DB, `${DEALS} ORDER BY COALESCE(d.closed_date, d.created_date) DESC, d.number DESC`);
  return c.json({ today: today(), rows, summary: pipelineSummary(rows, today()), chance: CHANCE, sources: SOURCES, lost_reasons: LOST_REASONS });
});

crm.get('/deals/:id', async (c) => {
  const db = c.env.DB;
  const deal = await mustFind(db, `${DEALS} WHERE d.id = ?`, c.req.param('id'), 'Deal');
  const [log, lines] = await Promise.all([
    all(db, 'SELECT * FROM deal_log WHERE deal_id = ? ORDER BY date DESC, id DESC', deal.id),
    all(db, `SELECT l.*, p.sku, p.uom FROM order_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id = ? ORDER BY l.line_no`, deal.order_id),
  ]);
  return c.json({ deal, log, lines, today: today(), chance: CHANCE, sources: SOURCES, lost_reasons: LOST_REASONS });
});

crm.post('/deals', async (c) => {
  can(c, 'sales');
  const fields = await dealFields(c.env.DB, await body(c));
  const ctx = await loadCtx(c.env.DB);
  const deal = createDeal(ctx, fields, today(), me(c));
  await commit(c.env.DB, ctx);
  audit(c, `Added a deal with ${deal.company}`, deal.number, `/crm/deals/${deal.id}`);
  return c.json({ id: deal.id, number: deal.number });
});

crm.put('/deals/:id', async (c) => {
  can(c, 'sales');
  const db = c.env.DB;
  const deal = await mustFind(db, 'SELECT * FROM deals WHERE id = ?', c.req.param('id'), 'Deal');
  const b = await body(c);
  // Once there is a quote, the customer on the deal is the customer on the quote.
  const fields = await dealFields(db, deal.order_id ? { ...b, partner_id: deal.partner_id } : b);
  const ctx = await loadCtx(db);
  ctx.update('deals', deal, fields);
  await commit(db, ctx);
  audit(c, `Edited the deal with ${deal.company}`, deal.number, `/crm/deals/${deal.id}`);
  return c.json({ ok: true });
});

crm.post('/deals/:id/:action', async (c) => {
  can(c, 'sales');
  const db = c.env.DB;
  const b = await body(c);
  const deal = await mustFind(db, 'SELECT * FROM deals WHERE id = ?', c.req.param('id'), 'Deal');
  const order = deal.order_id ? await first(db, 'SELECT * FROM orders WHERE id = ?', deal.order_id) : null;
  const ctx = await loadCtx(db);
  let did: string;
  let result: Row = {};
  switch (c.req.param('action')) {
    case 'contact': {
      const date = dateOr(b.date);
      if (date > today()) throw new AppError('That date has not happened yet. Use the next step for something planned.');
      recordContact(ctx, deal, { date, kind: String(b.kind), note: need(b.note, 'What was said', 1000) }, me(c));
      if (deal.stage !== 'won' && deal.stage !== 'lost') ctx.update('deals', deal, nextStep(b));
      did = `Recorded a ${b.kind} with ${deal.company}`;
      break;
    }
    case 'quote': {
      const made = quoteDeal(ctx, deal, Array.isArray(b.lines) ? b.lines : [], today(), me(c));
      result = { order_id: made.id, order_number: made.number };
      did = `Quoted ${deal.company} on ${made.number}`;
      break;
    }
    case 'won':
      winDeal(ctx, deal, order, today(), me(c));
      result = { order_id: order!.id, order_number: order!.number };
      did = `Won the deal with ${deal.company}`;
      break;
    case 'lost':
      loseDeal(ctx, deal, order, oneOf(b.reason, LOST_REASONS, 'why it was lost'), today(), me(c));
      did = `Lost the deal with ${deal.company}`;
      break;
    case 'reopen':
      reopenDeal(ctx, deal, today(), me(c));
      did = `Reopened the deal with ${deal.company}`;
      break;
    default: throw new AppError('Unknown action.', 404);
  }
  await commit(db, ctx);
  audit(c, did, deal.number, `/crm/deals/${deal.id}`);
  return c.json({ ok: true, ...result });
});
