// The rules for deals, and the figures worked out from them. Plain functions, like the rest of core/:
// they change rows through a Ctx and never touch the database.
import { AppError, Ctx, Row, uid } from './ctx';
import { cancelOrder, confirmOrder, createOrder } from './engine';

export const SOURCES = ['Website', 'Referral', 'Trade show', 'Walk-in', 'Cold call', 'Existing customer', 'Other'];
export const LOST_REASONS = ['Price', 'Chose a competitor', 'No reply', 'Not ready to buy', 'We could not supply it', 'Order cancelled', 'Other'];

/** How likely an open deal is to be won, by stage. A judgement, not a calculation: compare it with the real win rate. */
export const CHANCE: Record<string, number> = { new: 0.1, contacted: 0.3, quoted: 0.6, won: 1, lost: 0 };

export const isOpen = (deal: Row) => deal.stage !== 'won' && deal.stage !== 'lost';

function requireOpen(deal: Row) {
  if (!isOpen(deal)) throw new AppError(`This deal is already ${deal.stage}.`);
}

export function logDeal(ctx: Ctx, deal: Row, date: string, kind: string, note: string, user: string) {
  ctx.insert('deal_log', { deal_id: deal.id, date, kind, note, user_name: user });
}

export function createDeal(ctx: Ctx, fields: Row, date: string, user: string): Row {
  const deal = ctx.insert('deals', {
    id: uid(), number: ctx.next('deal'), title: '', company: '', contact: '', email: '', phone: '', city: '', source: '', stage: 'new',
    value: 0, partner_id: null, order_id: null, next_step: '', next_date: null, lost_reason: '', notes: '',
    created_date: date, closed_date: null, ...fields,
  });
  logDeal(ctx, deal, date, 'stage', 'Enquiry received', user);
  return deal;
}

/** Records a call, email, meeting or note. Speaking to a new enquiry for the first time moves it on to Contacted. */
export function recordContact(ctx: Ctx, deal: Row, input: { date: string; kind: string; note: string }, user: string) {
  if (!['call', 'email', 'meeting', 'note'].includes(input.kind)) throw new AppError('Choose call, email, meeting or note.');
  logDeal(ctx, deal, input.date, input.kind, input.note, user);
  if (deal.stage === 'new' && input.kind !== 'note') ctx.update('deals', deal, { stage: 'contacted' });
}

/**
 * Turns a deal into a quote: a draft sales order for the customer. Someone who is not a customer yet
 * becomes one here, so their details are never typed twice.
 */
export function quoteDeal(ctx: Ctx, deal: Row, lines: { product_id: string; qty: number; unit_price?: number }[], date: string, user: string) {
  requireOpen(deal);
  if (deal.order_id) throw new AppError('This deal already has a quote. Open the quote to change it.');
  let partnerId = deal.partner_id;
  if (!partnerId) {
    partnerId = ctx.insert('partners', {
      id: uid(), kind: 'customer', name: deal.company, contact: deal.contact, email: deal.email, phone: deal.phone, city: deal.city,
      terms_days: 30, notes: '', archived: 0,
    }).id;
  }
  const { order } = createOrder(ctx, 'sale', { partner_id: partnerId, date, notes: deal.title }, lines);
  ctx.update('deals', deal, { stage: 'quoted', partner_id: partnerId, order_id: order.id, value: order.subtotal });
  logDeal(ctx, deal, date, 'stage', `Quote ${order.number} sent`, user);
  return order;
}

function closeDeal(ctx: Ctx, deal: Row, stage: 'won' | 'lost', reason: string, date: string, user: string) {
  ctx.update('deals', deal, { stage, lost_reason: reason, closed_date: date, next_step: '', next_date: null });
  logDeal(ctx, deal, date, 'stage', stage === 'won' ? 'Won' : `Lost: ${reason}`, user);
}

/** The customer said yes. The quote becomes a confirmed sales order and the rest of the ERP takes over. */
export function winDeal(ctx: Ctx, deal: Row, order: Row | null, date: string, user: string) {
  requireOpen(deal);
  if (!order) throw new AppError('Create a quote first. A deal is won when the customer accepts one.');
  if (order.status === 'draft') confirmOrder(ctx, order);
  closeDeal(ctx, deal, 'won', '', date, user);
}

/** The customer said no. A quote that was still waiting is cancelled with it. */
export function loseDeal(ctx: Ctx, deal: Row, order: Row | null, reason: string, date: string, user: string) {
  requireOpen(deal);
  if (order?.status === 'draft') cancelOrder(ctx, order, []);
  closeDeal(ctx, deal, 'lost', reason, date, user);
}

/** A lost deal comes back to life, without its cancelled quote. */
export function reopenDeal(ctx: Ctx, deal: Row, date: string, user: string) {
  if (deal.stage !== 'lost') throw new AppError('Only a lost deal can be reopened.');
  ctx.update('deals', deal, { stage: 'contacted', lost_reason: '', closed_date: null, order_id: null });
  logDeal(ctx, deal, date, 'stage', 'Reopened', user);
}

/** Someone confirmed or cancelled the order itself, so the deal behind it follows. */
export function followOrder(ctx: Ctx, deal: Row, order: Row, date: string, user: string) {
  if (order.status === 'confirmed' && isOpen(deal)) closeDeal(ctx, deal, 'won', '', date, user);
  if (order.status === 'cancelled' && deal.stage !== 'lost') closeDeal(ctx, deal, 'lost', 'Order cancelled', date, user);
}

const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** The pipeline in numbers. `deals` is every deal, open and closed. */
export function pipelineSummary(deals: Row[], today: string) {
  const open = deals.filter(isOpen);
  const won = deals.filter((d) => d.stage === 'won');
  const lost = deals.filter((d) => d.stage === 'lost');
  const sum = (rows: Row[]) => rows.reduce((t, d) => t + d.value, 0);
  const count = (key: string, rows: Row[]) => [...new Set(rows.map((d) => d[key] || 'Not recorded'))].map((name) => {
    const mine = rows.filter((d) => (d[key] || 'Not recorded') === name);
    const w = mine.filter((d) => d.stage === 'won'), l = mine.filter((d) => d.stage === 'lost');
    return { name, deals: mine.length, won: w.length, lost: l.length, won_value: sum(w), win_rate: w.length + l.length ? w.length / (w.length + l.length) : null };
  }).sort((a, b) => b.won_value - a.won_value || b.deals - a.deals);
  return {
    open: open.length,
    open_value: sum(open),
    weighted_value: Math.round(open.reduce((t, d) => t + d.value * CHANCE[d.stage], 0)),
    due: open.filter((d) => d.next_date && d.next_date <= today).length,
    no_next_step: open.filter((d) => !d.next_date).length,
    won: won.length,
    won_value: sum(won),
    lost: lost.length,
    win_rate: won.length + lost.length ? won.length / (won.length + lost.length) : null,
    days_to_win: won.length ? Math.round(won.reduce((t, d) => t + days(d.created_date, d.closed_date), 0) / won.length) : null,
    sources: count('source', deals),
    lost_reasons: count('lost_reason', lost).map(({ name, deals }) => ({ name, deals })).sort((a, b) => b.deals - a.deals),
  };
}
