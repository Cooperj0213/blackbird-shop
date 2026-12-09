-- Blackbird shop system: initial schema. All money is stored in cents (INTEGER).

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO settings (key, value) VALUES
  ('shop_name', 'Blackbird Motor Works'),
  ('shop_address', 'O''Fallon, Missouri'),
  ('shop_phone', ''),
  ('labor_rate_cents', '0'),          -- set to the shop's real rate
  ('diag_rate_cents', '0'),
  ('parts_markup_pct', '0'),          -- flat markup used when no matrix row matches
  ('parts_matrix', '[]'),             -- JSON: [{"max_cost_cents":1000,"markup_pct":150}, ...] ascending
  ('shop_supplies_pct', '0'),         -- percent of labor
  ('shop_supplies_cap_cents', '0'),   -- 0 = no cap
  ('tax_rate_pct', '0'),              -- set to the shop's actual sales tax rate
  ('tax_parts', '1'),
  ('tax_labor', '0'),
  ('tax_fees', '0'),
  ('invoice_footer', 'Thank you for your business!');

CREATE TABLE employees (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('tech', 'advisor', 'owner')),
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE customers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  first_name TEXT NOT NULL DEFAULT '',
  last_name  TEXT NOT NULL DEFAULT '',
  company    TEXT NOT NULL DEFAULT '',
  phone      TEXT NOT NULL DEFAULT '',
  email      TEXT NOT NULL DEFAULT '',
  address    TEXT NOT NULL DEFAULT '',
  text_ok    INTEGER NOT NULL DEFAULT 0,
  notes      TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_customers_phone ON customers(phone);
CREATE INDEX idx_customers_last ON customers(last_name);

CREATE TABLE vehicles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  vin         TEXT NOT NULL DEFAULT '',
  year        INTEGER,
  make        TEXT NOT NULL DEFAULT '',
  model       TEXT NOT NULL DEFAULT '',
  trim        TEXT NOT NULL DEFAULT '',
  engine      TEXT NOT NULL DEFAULT '',
  plate       TEXT NOT NULL DEFAULT '',
  color       TEXT NOT NULL DEFAULT '',
  mileage     INTEGER,
  notes       TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_vehicles_customer ON vehicles(customer_id);
CREATE INDEX idx_vehicles_vin ON vehicles(vin);

-- One record moves through: estimate -> approved -> in_progress -> waiting_parts -> ready -> invoiced -> paid (or declined)
CREATE TABLE repair_orders (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  number         INTEGER NOT NULL UNIQUE,
  customer_id    INTEGER NOT NULL REFERENCES customers(id),
  vehicle_id     INTEGER NOT NULL REFERENCES vehicles(id),
  status         TEXT NOT NULL DEFAULT 'estimate'
                 CHECK (status IN ('estimate','approved','in_progress','waiting_parts','ready','invoiced','paid','declined')),
  advisor_id     INTEGER REFERENCES employees(id),
  tech_id        INTEGER REFERENCES employees(id),
  concern        TEXT NOT NULL DEFAULT '',
  cause          TEXT NOT NULL DEFAULT '',
  correction     TEXT NOT NULL DEFAULT '',
  tech_notes     TEXT NOT NULL DEFAULT '',
  mileage_in     INTEGER,
  mileage_out    INTEGER,
  promised_at    TEXT,
  approved_at    TEXT,
  invoiced_at    TEXT,
  paid_at        TEXT,
  -- totals snapshotted when invoiced so later settings changes don't alter old invoices
  labor_cents    INTEGER NOT NULL DEFAULT 0,
  parts_cents    INTEGER NOT NULL DEFAULT 0,
  fees_cents     INTEGER NOT NULL DEFAULT 0,
  supplies_cents INTEGER NOT NULL DEFAULT 0,
  tax_cents      INTEGER NOT NULL DEFAULT 0,
  total_cents    INTEGER NOT NULL DEFAULT 0,
  tax_rate_pct   REAL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_ro_status ON repair_orders(status);
CREATE INDEX idx_ro_customer ON repair_orders(customer_id);
CREATE INDEX idx_ro_vehicle ON repair_orders(vehicle_id);

CREATE TABLE ro_lines (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ro_id       INTEGER NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
  job         TEXT NOT NULL DEFAULT '',        -- groups lines into a job, e.g. "Front brakes"
  kind        TEXT NOT NULL CHECK (kind IN ('labor','part','fee','sublet')),
  description TEXT NOT NULL DEFAULT '',
  part_number TEXT NOT NULL DEFAULT '',
  quantity    REAL NOT NULL DEFAULT 1,         -- hours for labor, count for parts
  cost_cents  INTEGER NOT NULL DEFAULT 0,      -- shop cost (parts/sublet)
  price_cents INTEGER NOT NULL DEFAULT 0,      -- unit price to customer (labor rate for labor)
  taxable     INTEGER NOT NULL DEFAULT 1,
  tech_id     INTEGER REFERENCES employees(id),
  approved    INTEGER NOT NULL DEFAULT 1,      -- 0 = declined/deferred by customer
  sort        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_lines_ro ON ro_lines(ro_id);

CREATE TABLE payments (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ro_id        INTEGER NOT NULL REFERENCES repair_orders(id),
  amount_cents INTEGER NOT NULL,
  method       TEXT NOT NULL CHECK (method IN ('cash','card','check','other')),
  reference    TEXT NOT NULL DEFAULT '',
  paid_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_payments_ro ON payments(ro_id);

CREATE TABLE time_entries (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  ro_id       INTEGER REFERENCES repair_orders(id),  -- NULL = shop time (clocked in, not on a job)
  started_at  TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at    TEXT
);
CREATE INDEX idx_time_employee ON time_entries(employee_id);
CREATE INDEX idx_time_ro ON time_entries(ro_id);

CREATE TABLE appointments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER REFERENCES customers(id),
  vehicle_id  INTEGER REFERENCES vehicles(id),
  name        TEXT NOT NULL DEFAULT '',   -- for callers not yet in the system
  phone       TEXT NOT NULL DEFAULT '',
  starts_at   TEXT NOT NULL,
  duration_min INTEGER NOT NULL DEFAULT 60,
  reason      TEXT NOT NULL DEFAULT '',
  ro_id       INTEGER REFERENCES repair_orders(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_appt_start ON appointments(starts_at);
