-- Two-way texting, customer links (estimate approval, pay), online payments, review requests.

CREATE TABLE messages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id  INTEGER REFERENCES customers(id),
  ro_id        INTEGER REFERENCES repair_orders(id),
  direction    TEXT NOT NULL CHECK (direction IN ('in','out')),
  phone        TEXT NOT NULL,                 -- E.164, e.g. +16365551212
  body         TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'chat',  -- chat, estimate, ready, pay, review, system
  provider     TEXT NOT NULL DEFAULT '',      -- twilio, test, ...
  provider_id  TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT '',      -- queued, sent, delivered, failed, received, simulated
  error        TEXT NOT NULL DEFAULT '',
  read_at      TEXT,                          -- staff read time for inbound messages
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_messages_customer ON messages(customer_id, created_at);
CREATE INDEX idx_messages_phone ON messages(phone, created_at);
CREATE INDEX idx_messages_provider ON messages(provider_id);

CREATE TABLE sms_optouts (
  phone      TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Unguessable links sent to customers. kind: estimate (review + approve) or pay.
CREATE TABLE customer_links (
  token      TEXT PRIMARY KEY,
  ro_id      INTEGER NOT NULL REFERENCES repair_orders(id),
  kind       TEXT NOT NULL CHECK (kind IN ('estimate','pay')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  used_at    TEXT
);
CREATE INDEX idx_links_ro ON customer_links(ro_id);

CREATE TABLE payment_sessions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ro_id         INTEGER NOT NULL REFERENCES repair_orders(id),
  provider      TEXT NOT NULL,
  provider_ref  TEXT NOT NULL DEFAULT '',     -- e.g. Stripe checkout session id
  amount_cents  INTEGER NOT NULL,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','expired')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at       TEXT
);
CREATE INDEX idx_paysess_ref ON payment_sessions(provider_ref);

-- Record of estimate approvals made by customers through a link.
CREATE TABLE approvals (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ro_id       INTEGER NOT NULL REFERENCES repair_orders(id),
  name        TEXT NOT NULL,
  approved_line_ids TEXT NOT NULL,            -- JSON array
  declined_line_ids TEXT NOT NULL,            -- JSON array
  total_cents INTEGER NOT NULL,
  ip          TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE repair_orders ADD COLUMN review_requested_at TEXT;
ALTER TABLE customers ADD COLUMN text_ok_at TEXT;

INSERT INTO settings (key, value) VALUES
  ('google_review_url', ''),
  ('auto_review_request', '0'),
  ('tpl_estimate', 'Hi {first}, your estimate from {shop} for the {vehicle} is ready: {link} Reply here with questions.'),
  ('tpl_ready', 'Hi {first}, your {vehicle} is ready for pickup at {shop}. Total due: {balance}.'),
  ('tpl_pay', 'Hi {first}, you can pay {balance} for your {vehicle} here: {link}'),
  ('tpl_review', 'Thanks for choosing {shop}, {first}! Would you leave us a quick review? {review}'),
  ('tpl_help', '{shop}: {phone}. Reply STOP to stop texts.')
ON CONFLICT(key) DO NOTHING;
