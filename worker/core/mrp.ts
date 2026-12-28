// Material requirements planning (MRP). Pure functions, no database.
//
// The question MRP answers: given what we expect to sell, what must we make and buy, and when?
//
// It works week by week, top down through the bills of materials:
//   1. Start with the products customers buy. Each week, stock falls by the forecast demand
//      and rises by anything already due to arrive.
//   2. When projected stock would drop below its safety level, plan a production run (or a
//      purchase) big enough to restore it, rounded up to the usual batch size.
//   3. A planned production run creates demand for its components, in the week the run starts.
//      That "dependent demand" is passed down, and the same logic is applied to each component.
//   4. Anything that must be bought is ordered a lead time before it is needed.

export type MrpInput = {
  id: string;
  sku: string;
  name: string;
  uom: string;
  manufactured: boolean;
  supplier_name: string | null;
  on_hand: number;
  /** Stock should not be planned to fall below this. */
  safety_stock: number;
  /** Usual batch or order size. Planned quantities are rounded up to a multiple of it. */
  lot_size: number;
  lead_time_days: number;
  /** Forecast demand from customers per week (zero for materials nobody buys directly). */
  weekly_demand: number;
  /** Quantity already due to arrive in each week, from open purchase orders and planned work orders. */
  scheduled: number[];
  /** What one unit is made from. Empty for bought items. */
  components: { id: string; qty: number }[];
};

export type MrpRow = MrpInput & {
  /** How far down the bills of materials this item sits: 0 is sold to customers only. */
  level: number;
  demand: number[];      // from customers
  dependent: number[];   // from production of other products
  planned: number[];     // new production or purchases MRP proposes, by the week they arrive
  projected: number[];   // stock at the end of each week if the plan is followed
};

export type MrpAction = {
  product_id: string;
  name: string;
  uom: string;
  type: 'make' | 'buy';
  qty: number;
  /** Week the order must be placed or the run started. 0 is this week. */
  start_week: number;
  /** Week the goods are needed. */
  due_week: number;
  /** True when the lead time means this should already have been started. */
  late: boolean;
  supplier_name: string | null;
};

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function planMrp(inputs: MrpInput[], weeks: number): { rows: MrpRow[]; actions: MrpAction[] } {
  const byId = new Map(inputs.map((i) => [i.id, i]));

  // An item's level is one more than the deepest product that uses it, so parents are always planned first.
  const levels = new Map<string, number>();
  const levelOf = (id: string, seen = new Set<string>()): number => {
    if (levels.has(id)) return levels.get(id)!;
    if (seen.has(id)) return 0; // a recipe that contains itself; ignore the loop
    seen.add(id);
    let level = 0;
    for (const parent of inputs) {
      if (parent.components.some((c) => c.id === id)) level = Math.max(level, levelOf(parent.id, seen) + 1);
    }
    levels.set(id, level);
    return level;
  };
  const ordered = [...inputs].sort((a, b) => levelOf(a.id) - levelOf(b.id));

  const dependent = new Map(inputs.map((i) => [i.id, Array(weeks).fill(0) as number[]]));
  const rows: MrpRow[] = [];
  const actions: MrpAction[] = [];

  for (const item of ordered) {
    const leadWeeks = Math.floor(Math.max(0, item.lead_time_days) / 7);
    const dep = dependent.get(item.id)!;
    const demand = Array(weeks).fill(round3(item.weekly_demand)) as number[];
    const planned = Array(weeks).fill(0) as number[];
    const projected: number[] = [];
    const lot = item.lot_size > 0 ? item.lot_size : 1;
    let stock = item.on_hand;

    for (let w = 0; w < weeks; w++) {
      stock = stock + (item.scheduled[w] ?? 0) - demand[w] - dep[w];
      if (stock < item.safety_stock - 1e-9 && demand[w] + dep[w] > 0) {
        const qty = Math.ceil((item.safety_stock - stock) / lot) * lot;
        planned[w] = round3(qty);
        stock += qty;
        const start = w - leadWeeks;
        actions.push({
          product_id: item.id, name: item.name, uom: item.uom, type: item.manufactured ? 'make' : 'buy', qty: round3(qty),
          start_week: Math.max(0, start), due_week: w, late: start < 0, supplier_name: item.supplier_name,
        });
        // Making this needs its components in the week production starts.
        for (const c of item.components) {
          const child = dependent.get(c.id);
          if (child && byId.has(c.id)) child[Math.max(0, start)] = round3(child[Math.max(0, start)] + qty * c.qty);
        }
      }
      projected.push(round3(stock));
    }
    rows.push({ ...item, level: levelOf(item.id), demand, dependent: dep.map(round3), planned, projected });
  }

  actions.sort((a, b) => a.start_week - b.start_week || Number(b.late) - Number(a.late) || a.name.localeCompare(b.name));
  return { rows, actions };
}
