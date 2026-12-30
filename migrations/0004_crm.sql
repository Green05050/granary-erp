-- Version 4: CRM. What happens before the order: enquiries, quotes and follow-ups.

-- One possible sale. It starts as an enquiry and ends won (the quote was accepted) or lost.
CREATE TABLE deals (
  id           TEXT PRIMARY KEY,
  number       TEXT NOT NULL UNIQUE,
  title        TEXT NOT NULL,
  company      TEXT NOT NULL,
  contact      TEXT NOT NULL DEFAULT '',
  email        TEXT NOT NULL DEFAULT '',
  phone        TEXT NOT NULL DEFAULT '',
  city         TEXT NOT NULL DEFAULT '',
  source       TEXT NOT NULL DEFAULT '',          -- how they found the business
  stage        TEXT NOT NULL CHECK (stage IN ('new','contacted','quoted','won','lost')),
  value        INTEGER NOT NULL DEFAULT 0,        -- an estimate, until there is a quote to read it from
  partner_id   TEXT REFERENCES partners(id),      -- set once they are a customer
  order_id     TEXT REFERENCES orders(id),        -- the quote, which becomes the sales order
  next_step    TEXT NOT NULL DEFAULT '',
  next_date    TEXT,
  lost_reason  TEXT NOT NULL DEFAULT '',
  notes        TEXT NOT NULL DEFAULT '',
  created_date TEXT NOT NULL,
  closed_date  TEXT
);

-- What has been said and done on a deal: calls, emails, meetings, notes, and every change of stage.
CREATE TABLE deal_log (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  deal_id   TEXT NOT NULL REFERENCES deals(id),
  date      TEXT NOT NULL,
  kind      TEXT NOT NULL CHECK (kind IN ('call','email','meeting','note','stage')),
  note      TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT ''
);

CREATE INDEX deals_stage ON deals(stage);
CREATE INDEX deals_order ON deals(order_id);
CREATE INDEX deals_partner ON deals(partner_id);
CREATE INDEX deal_log_deal ON deal_log(deal_id);
