import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { getSignedCookie, setSignedCookie, deleteCookie } from 'hono/cookie';
import { computeTotals, suggestPartPrice, type Line, type MatrixRow, type Settings } from './calc';
import { parseCsv, mapHeaders, toRecords, customerKey, digits } from './csv';

type Env = {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_PASSWORD: string;
  SESSION_SECRET: string;
};

const app = new Hono<{ Bindings: Env }>();
const SESSION = 'bb_session';
const LOCKED = new Set(['invoiced', 'paid']);
const STATUSES = ['estimate', 'approved', 'in_progress', 'waiting_parts', 'ready', 'invoiced', 'paid', 'declined'];

class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
app.onError((err, c) => {
  if (err instanceof ApiError) return c.json({ error: err.message }, err.status as 400);
  console.error(err);
  return c.json({ error: 'Server error: ' + err.message }, 500);
});

// ---------- auth ----------
app.post('/api/login', async (c) => {
  const { password } = await c.req.json<{ password: string }>();
  if (!c.env.APP_PASSWORD || !c.env.SESSION_SECRET) throw new ApiError(500, 'APP_PASSWORD and SESSION_SECRET must be set');
  if (password !== c.env.APP_PASSWORD) throw new ApiError(401, 'Wrong password');
  await setSignedCookie(c, SESSION, String(Date.now()), c.env.SESSION_SECRET, {
    httpOnly: true, secure: true, sameSite: 'Strict', path: '/', maxAge: 60 * 60 * 24 * 14,
  });
  return c.json({ ok: true });
});
app.post('/api/logout', (c) => { deleteCookie(c, SESSION, { path: '/' }); return c.json({ ok: true }); });

app.use('/api/*', async (c: Context<{ Bindings: Env }>, next: Next) => {
  if (c.req.path === '/api/login') return next();
  const v = c.env.SESSION_SECRET ? await getSignedCookie(c, c.env.SESSION_SECRET, SESSION) : false;
  if (!v) return c.json({ error: 'Not signed in' }, 401);
  return next();
});

// ---------- helpers ----------
const all = async <T = any>(db: D1Database, sql: string, ...args: unknown[]) =>
  (await db.prepare(sql).bind(...args).all<T>()).results;
const first = <T = any>(db: D1Database, sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).first<T>();
const run = (db: D1Database, sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).run();
const num = (v: unknown) => { const n = Number(v); if (!Number.isFinite(n)) throw new ApiError(400, `Bad number: ${v}`); return n; };
const intId = (v: string) => { const n = parseInt(v, 10); if (!Number.isFinite(n)) throw new ApiError(400, 'Bad id'); return n; };

async function loadSettings(db: D1Database): Promise<Record<string, string>> {
  const rows = await all<{ key: string; value: string }>(db, 'SELECT key, value FROM settings');
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
function calcSettings(s: Record<string, string>): Settings {
  return {
    shop_supplies_pct: Number(s.shop_supplies_pct || 0),
    shop_supplies_cap_cents: Number(s.shop_supplies_cap_cents || 0),
    tax_rate_pct: Number(s.tax_rate_pct || 0),
    tax_parts: s.tax_parts === '1',
    tax_labor: s.tax_labor === '1',
    tax_fees: s.tax_fees === '1',
  };
}

async function roTotals(db: D1Database, roId: number) {
  const lines = await all<Line>(db, 'SELECT * FROM ro_lines WHERE ro_id = ?', roId);
  return computeTotals(lines, calcSettings(await loadSettings(db)));
}

async function getRo(db: D1Database, id: number) {
  const ro = await first<any>(db, `
    SELECT r.*, c.first_name, c.last_name, c.company, c.phone, c.email, c.address, c.text_ok,
           v.vin, v.year, v.make, v.model, v.engine, v.plate, v.color,
           a.name AS advisor_name, t.name AS tech_name
    FROM repair_orders r
    JOIN customers c ON c.id = r.customer_id
    JOIN vehicles v ON v.id = r.vehicle_id
    LEFT JOIN employees a ON a.id = r.advisor_id
    LEFT JOIN employees t ON t.id = r.tech_id
    WHERE r.id = ?`, id);
  if (!ro) throw new ApiError(404, 'Repair order not found');
  const lines = await all(db, `SELECT l.*, e.name AS tech_name FROM ro_lines l LEFT JOIN employees e ON e.id = l.tech_id
                               WHERE l.ro_id = ? ORDER BY l.job, l.sort, l.id`, id);
  const payments = await all(db, 'SELECT * FROM payments WHERE ro_id = ? ORDER BY paid_at', id);
  const time = await all(db, `SELECT t.*, e.name FROM time_entries t JOIN employees e ON e.id = t.employee_id
                              WHERE t.ro_id = ? ORDER BY t.started_at`, id);
  // Invoiced/paid ROs show the totals frozen at invoice time; open ROs are live.
  const totals = LOCKED.has(ro.status)
    ? { labor_cents: ro.labor_cents, parts_cents: ro.parts_cents, fees_cents: ro.fees_cents, supplies_cents: ro.supplies_cents,
        tax_cents: ro.tax_cents, total_cents: ro.total_cents }
    : await roTotals(db, id);
  const paid = payments.reduce((s: number, p: any) => s + p.amount_cents, 0);
  return { ...ro, lines, payments, time, totals, paid_cents: paid, balance_cents: totals.total_cents - paid };
}

async function assertEditable(db: D1Database, roId: number) {
  const ro = await first<{ status: string }>(db, 'SELECT status FROM repair_orders WHERE id = ?', roId);
  if (!ro) throw new ApiError(404, 'Repair order not found');
  if (LOCKED.has(ro.status)) throw new ApiError(409, 'This repair order is invoiced. Reopen it before changing lines.');
}

// ---------- settings & employees ----------
app.get('/api/settings', async (c) => c.json(await loadSettings(c.env.DB)));
app.put('/api/settings', async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  const stmts = Object.entries(body).map(([k, v]) =>
    c.env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .bind(k, typeof v === 'string' ? v : JSON.stringify(v)));
  if (stmts.length) await c.env.DB.batch(stmts);
  return c.json(await loadSettings(c.env.DB));
});

app.get('/api/employees', async (c) => c.json(await all(c.env.DB, 'SELECT * FROM employees ORDER BY active DESC, name')));
app.post('/api/employees', async (c) => {
  const b = await c.req.json<any>();
  if (!b.name || !['tech', 'advisor', 'owner'].includes(b.role)) throw new ApiError(400, 'Name and role (tech, advisor, owner) required');
  const r = await run(c.env.DB, 'INSERT INTO employees (name, role) VALUES (?, ?)', b.name, b.role);
  return c.json({ id: r.meta.last_row_id });
});
app.put('/api/employees/:id', async (c) => {
  const b = await c.req.json<any>();
  await run(c.env.DB, 'UPDATE employees SET name = ?, role = ?, active = ? WHERE id = ?', b.name, b.role, b.active ? 1 : 0, intId(c.req.param('id')));
  return c.json({ ok: true });
});

// ---------- customers & vehicles ----------
const CUST_FIELDS = ['first_name', 'last_name', 'company', 'phone', 'email', 'address', 'text_ok', 'notes'];
const VEH_FIELDS = ['vin', 'year', 'make', 'model', 'trim', 'engine', 'plate', 'color', 'mileage', 'notes'];
const pick = (b: any, fields: string[]) => fields.map((f) => (f === 'text_ok' ? (b[f] ? 1 : 0) : b[f] ?? (['year', 'mileage'].includes(f) ? null : '')));

app.get('/api/search', async (c) => {
  const q = (c.req.query('q') || '').trim();
  if (q.length < 2) return c.json({ customers: [], vehicles: [] });
  const like = `%${q}%`;
  const ph = digits(q);
  const customers = await all(c.env.DB, `
    SELECT * FROM customers
    WHERE first_name || ' ' || last_name LIKE ?1 OR last_name LIKE ?1 OR company LIKE ?1 OR email LIKE ?1
       OR (?2 <> '' AND replace(replace(replace(replace(phone,'-',''),'(',''),')',''),' ','') LIKE ?3)
    ORDER BY last_name, first_name LIMIT 25`, like, ph, `%${ph}%`);
  const vehicles = await all(c.env.DB, `
    SELECT v.*, c.first_name, c.last_name, c.company FROM vehicles v JOIN customers c ON c.id = v.customer_id
    WHERE v.vin LIKE ?1 OR v.plate LIKE ?1 OR (v.make || ' ' || v.model) LIKE ?1 LIMIT 25`, like);
  return c.json({ customers, vehicles });
});

app.get('/api/customers', async (c) =>
  c.json(await all(c.env.DB, 'SELECT * FROM customers ORDER BY created_at DESC LIMIT 100')));
app.get('/api/customers/:id', async (c) => {
  const id = intId(c.req.param('id'));
  const customer = await first(c.env.DB, 'SELECT * FROM customers WHERE id = ?', id);
  if (!customer) throw new ApiError(404, 'Customer not found');
  const vehicles = await all(c.env.DB, 'SELECT * FROM vehicles WHERE customer_id = ? ORDER BY year DESC', id);
  const ros = await all(c.env.DB, `SELECT r.id, r.number, r.status, r.total_cents, r.created_at, r.concern, v.year, v.make, v.model
                                   FROM repair_orders r JOIN vehicles v ON v.id = r.vehicle_id
                                   WHERE r.customer_id = ? ORDER BY r.created_at DESC`, id);
  return c.json({ ...customer, vehicles, ros });
});
app.post('/api/customers', async (c) => {
  const b = await c.req.json<any>();
  if (!b.first_name && !b.last_name && !b.company) throw new ApiError(400, 'Enter a name or company');
  const r = await run(c.env.DB, `INSERT INTO customers (${CUST_FIELDS.join(',')}) VALUES (${CUST_FIELDS.map(() => '?').join(',')})`, ...pick(b, CUST_FIELDS));
  return c.json({ id: r.meta.last_row_id });
});
app.put('/api/customers/:id', async (c) => {
  const b = await c.req.json<any>();
  await run(c.env.DB, `UPDATE customers SET ${CUST_FIELDS.map((f) => `${f} = ?`).join(',')} WHERE id = ?`, ...pick(b, CUST_FIELDS), intId(c.req.param('id')));
  return c.json({ ok: true });
});

app.get('/api/vehicles/:id', async (c) => {
  const id = intId(c.req.param('id'));
  const v = await first(c.env.DB, 'SELECT * FROM vehicles WHERE id = ?', id);
  if (!v) throw new ApiError(404, 'Vehicle not found');
  const ros = await all(c.env.DB, 'SELECT id, number, status, total_cents, created_at, concern, mileage_in FROM repair_orders WHERE vehicle_id = ? ORDER BY created_at DESC', id);
  return c.json({ ...v, ros });
});
app.post('/api/vehicles', async (c) => {
  const b = await c.req.json<any>();
  if (!b.customer_id) throw new ApiError(400, 'customer_id required');
  const r = await run(c.env.DB, `INSERT INTO vehicles (customer_id, ${VEH_FIELDS.join(',')}) VALUES (?, ${VEH_FIELDS.map(() => '?').join(',')})`,
    num(b.customer_id), ...pick(b, VEH_FIELDS));
  return c.json({ id: r.meta.last_row_id });
});
app.put('/api/vehicles/:id', async (c) => {
  const b = await c.req.json<any>();
  await run(c.env.DB, `UPDATE vehicles SET ${VEH_FIELDS.map((f) => `${f} = ?`).join(',')} WHERE id = ?`, ...pick(b, VEH_FIELDS), intId(c.req.param('id')));
  return c.json({ ok: true });
});

// Free VIN decode from NHTSA vPIC (US government, no key needed).
app.get('/api/vin/:vin', async (c) => {
  const vin = c.req.param('vin').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (vin.length !== 17) throw new ApiError(400, 'A VIN is 17 characters');
  const res = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${vin}?format=json`);
  if (!res.ok) throw new ApiError(502, 'VIN lookup service did not answer');
  const data = await res.json<any>();
  const r = data.Results?.[0] ?? {};
  const engine = [r.DisplacementL && `${Number(r.DisplacementL).toFixed(1)}L`, r.EngineCylinders && `${r.EngineCylinders}cyl`, r.FuelTypePrimary]
    .filter(Boolean).join(' ');
  return c.json({
    vin, year: r.ModelYear ? Number(r.ModelYear) : null, make: r.Make || '', model: r.Model || '', trim: r.Trim || '',
    engine, error: r.ErrorCode && r.ErrorCode !== '0' ? r.ErrorText : null,
  });
});

// ---------- repair orders ----------
app.get('/api/ros', async (c) => {
  const status = c.req.query('status');
  const where = status ? 'WHERE r.status IN (' + status.split(',').map(() => '?').join(',') + ')' : '';
  const args = status ? status.split(',') : [];
  const rows = await all(c.env.DB, `
    SELECT r.id, r.number, r.status, r.concern, r.promised_at, r.created_at, r.updated_at, r.total_cents, r.tech_id, r.advisor_id,
           r.vehicle_id, r.customer_id, c.first_name, c.last_name, c.company, c.phone,
           v.year, v.make, v.model, v.vin, v.plate, v.color, t.name AS tech_name, a.name AS advisor_name,
           COALESCE((SELECT SUM(amount_cents) FROM payments p WHERE p.ro_id = r.id), 0) AS paid_cents,
           (SELECT COUNT(*) FROM ro_lines l WHERE l.ro_id = r.id) AS line_count
    FROM repair_orders r JOIN customers c ON c.id = r.customer_id JOIN vehicles v ON v.id = r.vehicle_id
    LEFT JOIN employees t ON t.id = r.tech_id LEFT JOIN employees a ON a.id = r.advisor_id ${where}
    ORDER BY r.number DESC LIMIT 500`, ...args);
  // Open tickets don't have frozen totals yet, so work them out from their lines.
  const open = rows.filter((r: any) => !LOCKED.has(r.status));
  if (open.length) {
    const lines = await all<Line & { ro_id: number }>(c.env.DB,
      `SELECT * FROM ro_lines WHERE ro_id IN (${open.map(() => '?').join(',')})`, ...open.map((r: any) => r.id));
    const s = calcSettings(await loadSettings(c.env.DB));
    for (const r of open as any[]) r.total_cents = computeTotals(lines.filter((l) => l.ro_id === r.id), s).total_cents;
  }
  return c.json(rows);
});

app.post('/api/ros', async (c) => {
  const b = await c.req.json<any>();
  const veh = await first<{ customer_id: number }>(c.env.DB, 'SELECT customer_id FROM vehicles WHERE id = ?', num(b.vehicle_id));
  if (!veh) throw new ApiError(400, 'Pick a vehicle');
  const s = await loadSettings(c.env.DB);
  const max = await first<{ m: number | null }>(c.env.DB, 'SELECT MAX(number) AS m FROM repair_orders');
  const number = Math.max((max?.m ?? 0) + 1, Number(s.ro_start_number || 1001));
  const r = await run(c.env.DB, `INSERT INTO repair_orders (number, customer_id, vehicle_id, concern, mileage_in, advisor_id, promised_at)
                                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
    number, veh.customer_id, num(b.vehicle_id), b.concern ?? '', b.mileage_in ?? null, b.advisor_id ?? null, b.promised_at ?? null);
  if (b.mileage_in) await run(c.env.DB, 'UPDATE vehicles SET mileage = ? WHERE id = ? AND (mileage IS NULL OR mileage < ?)', b.mileage_in, b.vehicle_id, b.mileage_in);
  return c.json({ id: r.meta.last_row_id, number });
});

app.get('/api/ros/:id', async (c) => c.json(await getRo(c.env.DB, intId(c.req.param('id')))));

app.put('/api/ros/:id', async (c) => {
  const id = intId(c.req.param('id'));
  const b = await c.req.json<any>();
  const fields = ['concern', 'cause', 'correction', 'tech_notes', 'mileage_in', 'mileage_out', 'promised_at', 'advisor_id', 'tech_id'];
  const sets = fields.filter((f) => f in b);
  if (sets.length) {
    await run(c.env.DB, `UPDATE repair_orders SET ${sets.map((f) => `${f} = ?`).join(',')}, updated_at = datetime('now') WHERE id = ?`,
      ...sets.map((f) => (b[f] === '' && !['concern', 'cause', 'correction', 'tech_notes'].includes(f) ? null : b[f])), id);
  }
  return c.json(await getRo(c.env.DB, id));
});

app.post('/api/ros/:id/status', async (c) => {
  const id = intId(c.req.param('id'));
  const { status } = await c.req.json<{ status: string }>();
  if (!STATUSES.includes(status)) throw new ApiError(400, 'Unknown status');
  const ro = await getRo(c.env.DB, id);
  if (status === 'paid') throw new ApiError(400, 'Record a payment to mark it paid');
  if (status === 'invoiced') {
    if (!ro.lines.length) throw new ApiError(400, 'Add at least one line before invoicing');
    const t = await roTotals(c.env.DB, id);
    const rate = Number((await loadSettings(c.env.DB)).tax_rate_pct || 0);
    await run(c.env.DB, `UPDATE repair_orders SET status = 'invoiced', invoiced_at = datetime('now'), updated_at = datetime('now'),
      labor_cents = ?, parts_cents = ?, fees_cents = ?, supplies_cents = ?, tax_cents = ?, total_cents = ?, tax_rate_pct = ? WHERE id = ?`,
      t.labor_cents, t.parts_cents, t.fees_cents, t.supplies_cents, t.tax_cents, t.total_cents, rate, id);
    // A fully prepaid RO goes straight to paid.
    if (ro.paid_cents >= t.total_cents && t.total_cents > 0)
      await run(c.env.DB, `UPDATE repair_orders SET status = 'paid', paid_at = datetime('now') WHERE id = ?`, id);
  } else {
    if (LOCKED.has(ro.status) && ro.payments.length) throw new ApiError(409, 'This invoice has payments. Remove them before reopening.');
    const stamp = status === 'approved' ? ", approved_at = COALESCE(approved_at, datetime('now'))" : '';
    await run(c.env.DB, `UPDATE repair_orders SET status = ?, invoiced_at = CASE WHEN ? THEN NULL ELSE invoiced_at END,
      updated_at = datetime('now') ${stamp} WHERE id = ?`, status, LOCKED.has(ro.status) ? 1 : 0, id);
  }
  return c.json(await getRo(c.env.DB, id));
});

// lines
const LINE_FIELDS = ['job', 'kind', 'description', 'part_number', 'quantity', 'cost_cents', 'price_cents', 'taxable', 'tech_id', 'approved', 'sort'];
function lineValues(b: any) {
  if (!['labor', 'part', 'fee', 'sublet'].includes(b.kind)) throw new ApiError(400, 'Line kind must be labor, part, fee or sublet');
  return [b.job ?? '', b.kind, b.description ?? '', b.part_number ?? '', num(b.quantity ?? 1), Math.round(num(b.cost_cents ?? 0)),
    Math.round(num(b.price_cents ?? 0)), b.taxable === false || b.taxable === 0 ? 0 : 1, b.tech_id || null,
    b.approved === false || b.approved === 0 ? 0 : 1, num(b.sort ?? 0)];
}
app.post('/api/ros/:id/lines', async (c) => {
  const id = intId(c.req.param('id'));
  await assertEditable(c.env.DB, id);
  const b = await c.req.json<any>();
  await run(c.env.DB, `INSERT INTO ro_lines (ro_id, ${LINE_FIELDS.join(',')}) VALUES (?, ${LINE_FIELDS.map(() => '?').join(',')})`, id, ...lineValues(b));
  await run(c.env.DB, `UPDATE repair_orders SET updated_at = datetime('now') WHERE id = ?`, id);
  return c.json(await getRo(c.env.DB, id));
});
app.put('/api/ros/:id/lines/:lineId', async (c) => {
  const id = intId(c.req.param('id'));
  await assertEditable(c.env.DB, id);
  const b = await c.req.json<any>();
  await run(c.env.DB, `UPDATE ro_lines SET ${LINE_FIELDS.map((f) => `${f} = ?`).join(',')} WHERE id = ? AND ro_id = ?`,
    ...lineValues(b), intId(c.req.param('lineId')), id);
  return c.json(await getRo(c.env.DB, id));
});
app.delete('/api/ros/:id/lines/:lineId', async (c) => {
  const id = intId(c.req.param('id'));
  await assertEditable(c.env.DB, id);
  await run(c.env.DB, 'DELETE FROM ro_lines WHERE id = ? AND ro_id = ?', intId(c.req.param('lineId')), id);
  return c.json(await getRo(c.env.DB, id));
});

app.get('/api/part-price', async (c) => {
  const cost = Math.round(num(c.req.query('cost_cents')));
  const s = await loadSettings(c.env.DB);
  let matrix: MatrixRow[] = [];
  try { matrix = JSON.parse(s.parts_matrix || '[]'); } catch { /* bad matrix json: fall back to flat */ }
  return c.json({ price_cents: suggestPartPrice(cost, matrix, Number(s.parts_markup_pct || 0)) });
});

// payments
app.post('/api/ros/:id/payments', async (c) => {
  const id = intId(c.req.param('id'));
  const b = await c.req.json<any>();
  const amount = Math.round(num(b.amount_cents));
  if (amount <= 0) throw new ApiError(400, 'Payment must be more than zero');
  if (!['cash', 'card', 'check', 'other'].includes(b.method)) throw new ApiError(400, 'Pick cash, card, check or other');
  await run(c.env.DB, 'INSERT INTO payments (ro_id, amount_cents, method, reference) VALUES (?, ?, ?, ?)', id, amount, b.method, b.reference ?? '');
  const ro = await getRo(c.env.DB, id);
  if (ro.status === 'invoiced' && ro.balance_cents <= 0)
    await run(c.env.DB, `UPDATE repair_orders SET status = 'paid', paid_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`, id);
  return c.json(await getRo(c.env.DB, id));
});
app.delete('/api/ros/:id/payments/:pid', async (c) => {
  const id = intId(c.req.param('id'));
  await run(c.env.DB, 'DELETE FROM payments WHERE id = ? AND ro_id = ?', intId(c.req.param('pid')), id);
  await run(c.env.DB, `UPDATE repair_orders SET status = 'invoiced', paid_at = NULL WHERE id = ? AND status = 'paid'`, id);
  return c.json(await getRo(c.env.DB, id));
});

// ---------- tech time clock ----------
app.get('/api/clock', async (c) => c.json(await all(c.env.DB, `
  SELECT e.id, e.name, e.role, t.id AS entry_id, t.ro_id, t.started_at, r.number AS ro_number
  FROM employees e
  LEFT JOIN time_entries t ON t.employee_id = e.id AND t.ended_at IS NULL
  LEFT JOIN repair_orders r ON r.id = t.ro_id
  WHERE e.active = 1 ORDER BY e.name`)));

app.post('/api/clock/in', async (c) => {
  const b = await c.req.json<{ employee_id: number; ro_id?: number | null }>();
  const emp = num(b.employee_id);
  // Clocking onto a new job ends whatever that person was on.
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE time_entries SET ended_at = datetime('now') WHERE employee_id = ? AND ended_at IS NULL`).bind(emp),
    c.env.DB.prepare('INSERT INTO time_entries (employee_id, ro_id) VALUES (?, ?)').bind(emp, b.ro_id || null),
  ]);
  if (b.ro_id) await run(c.env.DB, `UPDATE repair_orders SET status = 'in_progress', updated_at = datetime('now') WHERE id = ? AND status = 'approved'`, b.ro_id);
  return c.json({ ok: true });
});
app.post('/api/clock/out', async (c) => {
  const b = await c.req.json<{ employee_id: number }>();
  await run(c.env.DB, `UPDATE time_entries SET ended_at = datetime('now') WHERE employee_id = ? AND ended_at IS NULL`, num(b.employee_id));
  return c.json({ ok: true });
});

// ---------- appointments ----------
app.get('/api/appointments', async (c) => {
  const from = c.req.query('from') || new Date().toISOString().slice(0, 10);
  const to = c.req.query('to') || from;
  return c.json(await all(c.env.DB, `
    SELECT a.*, c.first_name, c.last_name, v.year, v.make, v.model FROM appointments a
    LEFT JOIN customers c ON c.id = a.customer_id LEFT JOIN vehicles v ON v.id = a.vehicle_id
    WHERE date(a.starts_at) BETWEEN date(?) AND date(?) ORDER BY a.starts_at`, from, to));
});
app.post('/api/appointments', async (c) => {
  const b = await c.req.json<any>();
  if (!b.starts_at) throw new ApiError(400, 'Pick a date and time');
  const r = await run(c.env.DB, `INSERT INTO appointments (customer_id, vehicle_id, name, phone, starts_at, duration_min, reason)
                                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
    b.customer_id || null, b.vehicle_id || null, b.name ?? '', b.phone ?? '', b.starts_at, num(b.duration_min ?? 60), b.reason ?? '');
  return c.json({ id: r.meta.last_row_id });
});
app.delete('/api/appointments/:id', async (c) => {
  await run(c.env.DB, 'DELETE FROM appointments WHERE id = ?', intId(c.req.param('id')));
  return c.json({ ok: true });
});

// ---------- reports ----------
app.get('/api/reports/summary', async (c) => {
  const from = c.req.query('from') || new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const to = c.req.query('to') || new Date().toISOString().slice(0, 10);
  const db = c.env.DB;
  // Timestamps are stored in UTC; shift by the browser's offset so "today" means the shop's today.
  const tzMin = Math.max(-840, Math.min(840, Number(c.req.query('tz') || 0)));
  const tz = `${-tzMin} minutes`;
  const sales = await first<any>(db, `
    SELECT COUNT(*) AS ro_count, COALESCE(SUM(total_cents),0) AS total_cents, COALESCE(SUM(labor_cents),0) AS labor_cents,
           COALESCE(SUM(parts_cents),0) AS parts_cents, COALESCE(SUM(fees_cents + supplies_cents),0) AS fees_cents,
           COALESCE(SUM(tax_cents),0) AS tax_cents
    FROM repair_orders WHERE status IN ('invoiced','paid') AND date(invoiced_at, ?3) BETWEEN date(?1) AND date(?2)`, from, to, tz);
  const cost = await first<any>(db, `
    SELECT COALESCE(SUM(ROUND(l.quantity * l.cost_cents)),0) AS cost_cents FROM ro_lines l JOIN repair_orders r ON r.id = l.ro_id
    WHERE l.approved = 1 AND r.status IN ('invoiced','paid') AND date(r.invoiced_at, ?3) BETWEEN date(?1) AND date(?2)`, from, to, tz);
  const payments = await all(db, `SELECT method, COUNT(*) AS count, SUM(amount_cents) AS amount_cents FROM payments
                                  WHERE date(paid_at, ?3) BETWEEN date(?1) AND date(?2) GROUP BY method`, from, to, tz);
  const techs = await all(db, `
    SELECT e.id, e.name,
      (SELECT COALESCE(SUM(l.quantity),0) FROM ro_lines l JOIN repair_orders r ON r.id = l.ro_id
        WHERE l.kind = 'labor' AND l.approved = 1 AND COALESCE(l.tech_id, r.tech_id) = e.id
          AND r.status IN ('invoiced','paid') AND date(r.invoiced_at, ?3) BETWEEN date(?1) AND date(?2)) AS billed_hours,
      (SELECT COALESCE(SUM((julianday(COALESCE(t.ended_at, datetime('now'))) - julianday(t.started_at)) * 24),0)
        FROM time_entries t WHERE t.employee_id = e.id AND t.ro_id IS NOT NULL
          AND date(t.started_at, ?3) BETWEEN date(?1) AND date(?2)) AS clocked_hours
    FROM employees e WHERE e.role = 'tech' ORDER BY e.name`, from, to, tz);
  const open = await all(db, `SELECT status, COUNT(*) AS count FROM repair_orders WHERE status NOT IN ('invoiced','paid','declined') GROUP BY status`);
  const ar = await first<any>(db, `
    SELECT COALESCE(SUM(r.total_cents - COALESCE((SELECT SUM(amount_cents) FROM payments p WHERE p.ro_id = r.id),0)),0) AS cents
    FROM repair_orders r WHERE r.status = 'invoiced'`);
  return c.json({
    from, to, ...sales, cost_cents: cost.cost_cents,
    gross_profit_cents: sales.total_cents - sales.tax_cents - cost.cost_cents,
    avg_ro_cents: sales.ro_count ? Math.round(sales.total_cents / sales.ro_count) : 0,
    payments, techs, open, unpaid_cents: ar.cents,
  });
});

// ---------- import from Mitchell 1 Manager SE / ShopKey ----------
// Body: raw text of Followup.csv. ?dry=1 previews without writing.
app.post('/api/import/followup', async (c) => {
  const dry = c.req.query('dry') === '1';
  const text = await c.req.text();
  const rows = parseCsv(text);
  if (rows.length < 2) throw new ApiError(400, 'The file has no data rows');
  const mapping = mapHeaders(rows[0]);
  if (mapping.columns.first_name === undefined && mapping.columns.last_name === undefined && mapping.columns.full_name === undefined)
    throw new ApiError(400, `No name column found. Columns in the file: ${rows[0].join(', ')}`);
  const records = toRecords(rows.slice(1), mapping);
  const db = c.env.DB;

  // Existing customers and vehicles, so re-importing the file during the parallel run doesn't create duplicates.
  const existing = await all<any>(db, 'SELECT id, first_name, last_name, company, phone FROM customers');
  const custByKey = new Map<string, number>(existing.map((e) => [customerKey(e), e.id]));
  const vehRows = await all<any>(db, 'SELECT id, customer_id, vin, year, make, model FROM vehicles');
  const vehKey = (cid: number, v: { vin: string; year: number | null; make: string; model: string }) =>
    v.vin.length === 17 ? `vin:${v.vin}` : `c${cid}:${v.year}|${v.make.toLowerCase()}|${v.model.toLowerCase()}`;
  const vehByKey = new Map<string, number>(vehRows.map((v) => [vehKey(v.customer_id, v), v.id]));

  let newCustomers = 0, newVehicles = 0, updatedMileage = 0, skipped = 0;
  for (const r of records) {
    if (!r.first_name && !r.last_name && !r.company) { skipped++; continue; }
    const key = customerKey(r);
    let cid = custByKey.get(key);
    if (cid === undefined) {
      newCustomers++;
      if (dry) cid = -newCustomers;
      else {
        const res = await run(db, 'INSERT INTO customers (first_name, last_name, company, phone, email, address, notes) VALUES (?, ?, ?, ?, ?, ?, ?)',
          r.first_name, r.last_name, r.company, r.phone, r.email, r.address, 'Imported from Mitchell 1');
        cid = res.meta.last_row_id as number;
      }
      custByKey.set(key, cid);
    }
    if (!r.vin && !r.make && !r.model) continue;
    const vk = vehKey(cid, r);
    const vid = vehByKey.get(vk);
    if (vid === undefined) {
      newVehicles++;
      if (!dry) {
        const res = await run(db, 'INSERT INTO vehicles (customer_id, vin, year, make, model, engine, plate, mileage, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          cid, r.vin, r.year, r.make, r.model, r.engine, r.plate, r.mileage, 'Imported from Mitchell 1');
        vehByKey.set(vk, res.meta.last_row_id as number);
      } else vehByKey.set(vk, -newVehicles);
    } else if (r.mileage && vid > 0) {
      if (!dry) {
        const res = await run(db, 'UPDATE vehicles SET mileage = ? WHERE id = ? AND (mileage IS NULL OR mileage < ?)', r.mileage, vid, r.mileage);
        if (res.meta.changes) updatedMileage++;
      }
    }
  }
  return c.json({
    dry_run: dry, rows: records.length, new_customers: newCustomers, new_vehicles: newVehicles,
    updated_mileage: updatedMileage, skipped_no_name: skipped,
    mapped_columns: Object.fromEntries(Object.entries(mapping.columns).map(([k, i]) => [k, rows[0][i as number]])),
    ignored_columns: mapping.unmapped,
  });
});

// Everything else is the web app.
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
