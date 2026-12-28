-- Version 3: safer saves, sign-in limits, supplier price lists and budgets.

-- A save first inserts a row here only if the data it was based on has changed since it was read.
-- The CHECK then fails, which cancels the whole save. See Ctx.statements().
CREATE TABLE commit_guard (
  ok INTEGER NOT NULL CONSTRAINT stale_read CHECK (ok = 0)
);

-- Counts sign-in attempts per visitor and wrong passwords per visitor and account.
CREATE TABLE sign_in_limits (
  key          TEXT PRIMARY KEY,
  count        INTEGER NOT NULL,
  window_start TEXT NOT NULL
);

-- What each supplier charges for a product and how long they take. A product can have several sources.
CREATE TABLE supplier_prices (
  id             TEXT PRIMARY KEY,
  product_id     TEXT NOT NULL REFERENCES products(id),
  supplier_id    TEXT NOT NULL REFERENCES partners(id),
  price          INTEGER NOT NULL,
  lead_time_days INTEGER NOT NULL DEFAULT 7,
  UNIQUE (product_id, supplier_id)
);

-- The plan: what each income and cost account is expected to total in each month ('2027-01').
CREATE TABLE budgets (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  month      TEXT NOT NULL,
  amount     INTEGER NOT NULL,
  UNIQUE (account_id, month)
);

CREATE INDEX invoices_partner ON invoices(partner_id);
CREATE INDEX orders_partner ON orders(partner_id);
CREATE INDEX journal_entries_ref ON journal_entries(ref_id);
CREATE INDEX stock_moves_type ON stock_moves(ref_type, date);
