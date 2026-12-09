import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { getSignedCookie, setSignedCookie, deleteCookie } from 'hono/cookie';
import { computeTotals, suggestPartPrice, type Line, type MatrixRow, type Settings } from './calc';
import { parseCsv, mapHeaders, toRecords, customerKey, digits } from './csv';
import { smsProvider, payProvider, toE164, randomToken, fillTemplate, type ProviderEnv } from './providers';
import { estimatePage, payPage, messagePage, testPayPage } from './pages';

type Env = ProviderEnv & {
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
  if (b.text_ok) await run(c.env.DB, `UPDATE customers SET text_ok_at = datetime('now') WHERE id = ?`, r.meta.last_row_id);
  return c.json({ id: r.meta.last_row_id });
});
app.put('/api/customers/:id', async (c) => {
  const b = await c.req.json<any>();
  const id = intId(c.req.param('id'));
  await run(c.env.DB, `UPDATE customers SET ${CUST_FIELDS.map((f) => `${f} = ?`).join(',')} WHERE id = ?`, ...pick(b, CUST_FIELDS), id);
  // Keep a record of when texting consent was given (or cleared).
  await run(c.env.DB, `UPDATE customers SET text_ok_at = CASE WHEN text_ok = 1 THEN COALESCE(text_ok_at, datetime('now')) ELSE NULL END WHERE id = ?`, id);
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
  await recordPayment(c.env, new URL(c.req.url).origin, id, amount, b.method, b.reference ?? '');
  return c.json(await getRo(c.env.DB, id));
});

/** Record a payment, mark the RO paid when the balance hits zero, and send the review request if that's turned on. */
async function recordPayment(env: Env, origin: string, roId: number, amount: number, method: string, reference: string) {
  await run(env.DB, 'INSERT INTO payments (ro_id, amount_cents, method, reference) VALUES (?, ?, ?, ?)', roId, amount, method, reference);
  const ro = await getRo(env.DB, roId);
  if (ro.status === 'invoiced' && ro.balance_cents <= 0) {
    await run(env.DB, `UPDATE repair_orders SET status = 'paid', paid_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`, roId);
    const s = await loadSettings(env.DB);
    if (s.auto_review_request === '1' && s.google_review_url && !ro.review_requested_at && ro.text_ok) {
      try { await sendRoText(env, origin, roId, 'review'); } catch (e) { console.error('auto review request failed', e); }
    }
  }
}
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

// ---------- texting, customer links, online payments ----------
const LINK_DAYS = { estimate: 30, pay: 14 } as const;
const STOP_WORDS = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT'];
const START_WORDS = ['START', 'UNSTOP', 'YES', 'OPTIN'];

async function makeLink(db: D1Database, roId: number, kind: 'estimate' | 'pay') {
  const token = randomToken();
  await run(db, `INSERT INTO customer_links (token, ro_id, kind, expires_at) VALUES (?, ?, ?, datetime('now', ?))`, token, roId, kind, `+${LINK_DAYS[kind]} days`);
  return token;
}
async function getLink(db: D1Database, token: string, kind: 'estimate' | 'pay') {
  const l = await first<any>(db, `SELECT * FROM customer_links WHERE token = ? AND kind = ? AND expires_at > datetime('now')`, token, kind);
  return l;
}

/** Build the text for a ticket from a template. Creates the customer link the text needs. */
async function buildRoText(env: Env, origin: string, roId: number, kind: string) {
  const ro = await getRo(env.DB, roId);
  const s = await loadSettings(env.DB);
  const vars: Record<string, string> = {
    first: ro.first_name || ro.company || 'there', shop: s.shop_name, phone: s.shop_phone,
    vehicle: [ro.year, ro.make, ro.model].filter(Boolean).join(' ') || 'vehicle',
    balance: '$' + (Math.max(0, ro.balance_cents) / 100).toFixed(2), review: s.google_review_url, number: String(ro.number),
  };
  if (kind === 'estimate') {
    if (!ro.lines.length) throw new ApiError(400, 'Add work to the estimate before texting it');
    vars.link = `${origin}/e/${await makeLink(env.DB, roId, 'estimate')}`;
  }
  if (kind === 'pay') {
    if (ro.status !== 'invoiced') throw new ApiError(400, 'Invoice the ticket before sending a payment link');
    if (ro.balance_cents <= 0) throw new ApiError(400, 'Nothing is owed on this ticket');
    vars.link = `${origin}/p/${await makeLink(env.DB, roId, 'pay')}`;
  }
  if (kind === 'review' && !s.google_review_url) throw new ApiError(400, 'Add the Google review link in Settings first');
  const tpl = s[`tpl_${kind}`];
  if (!tpl) throw new ApiError(400, 'Unknown text type');
  return { ro, body: fillTemplate(tpl, vars) };
}

/** Send one text and log it. Refuses numbers that opted out and customers without texting consent. */
async function sendText(env: Env, origin: string, o: { customerId: number | null; roId?: number | null; phone: string; body: string; kind?: string; skipConsent?: boolean }) {
  const phone = toE164(o.phone);
  if (!phone) throw new ApiError(400, 'That phone number is not a valid mobile number');
  if (!o.body.trim()) throw new ApiError(400, 'Type a message');
  if (await first(env.DB, 'SELECT 1 FROM sms_optouts WHERE phone = ?', phone)) throw new ApiError(409, 'This number replied STOP. It can only get texts again if the customer texts START.');
  if (o.customerId && !o.skipConsent) {
    const cust = await first<any>(env.DB, 'SELECT text_ok FROM customers WHERE id = ?', o.customerId);
    if (!cust?.text_ok) throw new ApiError(409, 'This customer has not agreed to texts. Tick "OK to text" on their record once they agree.');
  }
  const sms = smsProvider(env);
  const r = await sms.send(phone, o.body.trim(), sms.live ? `${origin}/hooks/sms-status` : undefined);
  await run(env.DB, `INSERT INTO messages (customer_id, ro_id, direction, phone, body, kind, provider, provider_id, status, error)
                     VALUES (?, ?, 'out', ?, ?, ?, ?, ?, ?, ?)`,
    o.customerId, o.roId ?? null, phone, o.body.trim(), o.kind || 'chat', r.provider, r.id, r.status, r.error || '');
  if (r.status === 'failed') throw new ApiError(502, 'Text not sent: ' + (r.error || 'provider error'));
  return r;
}

async function sendRoText(env: Env, origin: string, roId: number, kind: string, bodyOverride?: string) {
  const { ro, body } = await buildRoText(env, origin, roId, kind);
  const r = await sendText(env, origin, { customerId: ro.customer_id, roId, phone: ro.phone, body: bodyOverride || body, kind });
  if (kind === 'review') await run(env.DB, `UPDATE repair_orders SET review_requested_at = datetime('now') WHERE id = ?`, roId);
  return r;
}

async function customerByPhone(db: D1Database, phone: string) {
  const ten = phone.replace(/\D/g, '').slice(-10);
  const rows = await all<any>(db, 'SELECT id, phone FROM customers WHERE phone <> \'\' ORDER BY id DESC');
  return rows.find((r) => r.phone.replace(/\D/g, '').slice(-10) === ten) || null;
}

async function receiveText(env: Env, origin: string, m: { from: string; body: string; id: string; provider: string }) {
  if (!m.from) return;
  const cust = await customerByPhone(env.DB, m.from);
  const openRo = cust ? await first<any>(env.DB, `SELECT id FROM repair_orders WHERE customer_id = ? AND status NOT IN ('paid','declined') ORDER BY updated_at DESC LIMIT 1`, cust.id) : null;
  await run(env.DB, `INSERT INTO messages (customer_id, ro_id, direction, phone, body, provider, provider_id, status) VALUES (?, ?, 'in', ?, ?, ?, ?, 'received')`,
    cust?.id ?? null, openRo?.id ?? null, m.from, m.body, m.provider, m.id);
  const word = m.body.trim().toUpperCase();
  if (STOP_WORDS.includes(word)) await run(env.DB, 'INSERT INTO sms_optouts (phone) VALUES (?) ON CONFLICT(phone) DO NOTHING', m.from);
  else if (START_WORDS.includes(word)) await run(env.DB, 'DELETE FROM sms_optouts WHERE phone = ?', m.from);
  else if (word === 'HELP' || word === 'INFO') {
    const s = await loadSettings(env.DB);
    try { await sendText(env, origin, { customerId: cust?.id ?? null, phone: m.from, body: fillTemplate(s.tpl_help, { shop: s.shop_name, phone: s.shop_phone }), kind: 'system', skipConsent: true }); }
    catch (e) { console.error('HELP reply failed', e); }
  }
}

// Staff API
app.get('/api/messaging/status', (c) => {
  let sms = { name: 'test', live: false, error: '' }, pay = { name: 'test', live: false, error: '' };
  try { const p = smsProvider(c.env); sms = { name: p.name, live: p.live, error: '' }; } catch (e: any) { sms.error = e.message; }
  try { const p = payProvider(c.env); pay = { name: p.name, live: p.live, error: '' }; } catch (e: any) { pay.error = e.message; }
  const origin = new URL(c.req.url).origin;
  return c.json({ sms, pay, webhooks: { sms: `${origin}/hooks/sms`, sms_status: `${origin}/hooks/sms-status`, pay: `${origin}/hooks/pay` } });
});

app.get('/api/conversations', async (c) => c.json(await all(c.env.DB, `
  SELECT m.phone, m.customer_id, c.first_name, c.last_name, c.company, m.body AS last_body, m.direction AS last_direction, m.created_at AS last_at,
         (SELECT COUNT(*) FROM messages u WHERE u.phone = m.phone AND u.direction = 'in' AND u.read_at IS NULL) AS unread,
         EXISTS(SELECT 1 FROM sms_optouts o WHERE o.phone = m.phone) AS opted_out
  FROM messages m LEFT JOIN customers c ON c.id = m.customer_id
  WHERE m.id = (SELECT MAX(id) FROM messages x WHERE x.phone = m.phone)
  ORDER BY m.id DESC LIMIT 200`)));

app.get('/api/unread', async (c) => c.json(await first(c.env.DB, `SELECT COUNT(*) AS count FROM messages WHERE direction = 'in' AND read_at IS NULL`)));

app.get('/api/messages', async (c) => {
  const phone = toE164(c.req.query('phone') || '');
  if (!phone) throw new ApiError(400, 'phone required');
  await run(c.env.DB, `UPDATE messages SET read_at = datetime('now') WHERE phone = ? AND direction = 'in' AND read_at IS NULL`, phone);
  const msgs = await all(c.env.DB, `SELECT m.*, r.number AS ro_number FROM messages m LEFT JOIN repair_orders r ON r.id = m.ro_id WHERE m.phone = ? ORDER BY m.id`, phone);
  const cust = await customerByPhone(c.env.DB, phone);
  const customer = cust ? await first(c.env.DB, 'SELECT * FROM customers WHERE id = ?', cust.id) : null;
  const opted_out = !!(await first(c.env.DB, 'SELECT 1 FROM sms_optouts WHERE phone = ?', phone));
  return c.json({ phone, customer, opted_out, messages: msgs });
});

app.post('/api/messages', async (c) => {
  const b = await c.req.json<{ phone: string; body: string; ro_id?: number }>();
  const cust = await customerByPhone(c.env.DB, toE164(b.phone));
  await sendText(c.env, new URL(c.req.url).origin, { customerId: cust?.id ?? null, roId: b.ro_id ?? null, phone: b.phone, body: b.body });
  return c.json({ ok: true });
});

app.get('/api/ros/:id/text-preview', async (c) => {
  const { ro, body } = await buildRoText(c.env, new URL(c.req.url).origin, intId(c.req.param('id')), c.req.query('kind') || '');
  return c.json({ body, phone: ro.phone, text_ok: !!ro.text_ok });
});
app.post('/api/ros/:id/text', async (c) => {
  const id = intId(c.req.param('id'));
  const b = await c.req.json<{ kind: string; body?: string }>();
  const ro = await getRo(c.env.DB, id);
  await sendText(c.env, new URL(c.req.url).origin, { customerId: ro.customer_id, roId: id, phone: ro.phone, body: b.body || '', kind: b.kind || 'chat' });
  if (b.kind === 'review') await run(c.env.DB, `UPDATE repair_orders SET review_requested_at = datetime('now') WHERE id = ?`, id);
  return c.json(await getRo(c.env.DB, id));
});

// Test mode only: pretend a customer texted the shop.
app.post('/api/test/inbound', async (c) => {
  const sms = smsProvider(c.env);
  if (sms.live) throw new ApiError(400, 'Only available in test mode');
  const m = await sms.parseInbound(c.req.raw, '');
  if (!m?.from) throw new ApiError(400, 'Enter a valid phone number');
  await receiveText(c.env, new URL(c.req.url).origin, { ...m, provider: 'test' });
  return c.json({ ok: true });
});

// Provider webhooks (public; each checks the provider's signature)
app.post('/hooks/sms', async (c) => {
  const sms = smsProvider(c.env);
  if (!sms.live) return c.text('Texting is in test mode', 404);
  const m = await sms.parseInbound(c.req.raw, c.req.url);
  if (!m) return c.text('Bad signature', 403);
  await receiveText(c.env, new URL(c.req.url).origin, { ...m, provider: sms.name });
  return sms.inboundReply();
});
app.post('/hooks/sms-status', async (c) => {
  const sms = smsProvider(c.env);
  if (!sms.live) return c.text('Texting is in test mode', 404);
  const u = await sms.parseStatus(c.req.raw, c.req.url);
  if (!u) return c.text('Bad signature', 403);
  if (u.id) await run(c.env.DB, `UPDATE messages SET status = ?, error = COALESCE(?, error) WHERE provider_id = ?`, u.status, u.error ?? null, u.id);
  return c.text('ok');
});
app.post('/hooks/pay', async (c) => {
  const pay = payProvider(c.env);
  if (!pay.live) return c.text('Payments are in test mode', 404);
  let evt;
  try { evt = await pay.parseWebhook(c.req.raw); } catch { return c.text('Bad signature', 400); }
  if (evt) await completePayment(c.env, new URL(c.req.url).origin, pay.name, evt.ref, evt.amountCents);
  return c.text('ok');
});

async function completePayment(env: Env, origin: string, provider: string, ref: string, amountCents: number) {
  const sess = await first<any>(env.DB, 'SELECT * FROM payment_sessions WHERE provider = ? AND provider_ref = ?', provider, ref);
  if (!sess || sess.status === 'paid') return false; // unknown or already handled (webhooks can repeat)
  const upd = await run(env.DB, `UPDATE payment_sessions SET status = 'paid', paid_at = datetime('now') WHERE id = ? AND status = 'open'`, sess.id);
  if (!upd.meta.changes) return false;
  await recordPayment(env, origin, sess.ro_id, amountCents || sess.amount_cents, 'card', `${provider} ${ref}`);
  return true;
}

// Customer-facing pages
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

app.get('/e/:token', async (c) => {
  const link = await getLink(c.env.DB, c.req.param('token'), 'estimate');
  const s = await loadSettings(c.env.DB);
  if (!link) return html(messagePage(s, 'This link has expired', 'Please call or text the shop for a new one.'), 404);
  const ro = await getRo(c.env.DB, link.ro_id);
  const approval = await first<any>(c.env.DB, 'SELECT * FROM approvals WHERE ro_id = ? ORDER BY id DESC LIMIT 1', link.ro_id);
  return html(estimatePage(s, ro, approval, computeTotals, calcSettings(s)));
});
app.post('/e/:token', async (c) => {
  const db = c.env.DB;
  const link = await getLink(db, c.req.param('token'), 'estimate');
  const s = await loadSettings(db);
  if (!link) return html(messagePage(s, 'This link has expired', 'Please call or text the shop for a new one.'), 404);
  const ro = await getRo(db, link.ro_id);
  if (!['estimate', 'approved'].includes(ro.status)) return html(messagePage(s, 'Work is already under way', 'Call the shop if you need to change anything.'));
  const form = await c.req.formData();
  const name = String(form.get('name') || '').trim().slice(0, 100);
  if (!name) return html(messagePage(s, 'Please type your name', 'Go back and type your name to approve.'), 400);
  const jobs = new Set(form.getAll('job').map(String));
  const approvedIds: number[] = [], declinedIds: number[] = [];
  for (const l of ro.lines as any[]) (jobs.has(l.job || `line-${l.id}`) ? approvedIds : declinedIds).push(l.id);
  if (!approvedIds.length) return html(messagePage(s, 'Nothing was selected', 'Go back and tick the work you want done, or call the shop.'), 400);
  const stmts = [
    ...approvedIds.map((id) => db.prepare('UPDATE ro_lines SET approved = 1 WHERE id = ? AND ro_id = ?').bind(id, ro.id)),
    ...declinedIds.map((id) => db.prepare('UPDATE ro_lines SET approved = 0 WHERE id = ? AND ro_id = ?').bind(id, ro.id)),
  ];
  await db.batch(stmts);
  const t = computeTotals(await all<Line>(db, 'SELECT * FROM ro_lines WHERE ro_id = ?', ro.id), calcSettings(s));
  await run(db, `INSERT INTO approvals (ro_id, name, approved_line_ids, declined_line_ids, total_cents, ip) VALUES (?, ?, ?, ?, ?, ?)`,
    ro.id, name, JSON.stringify(approvedIds), JSON.stringify(declinedIds), t.total_cents, c.req.header('cf-connecting-ip') || '');
  await run(db, `UPDATE repair_orders SET status = 'approved', approved_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`, ro.id);
  await run(db, `UPDATE customer_links SET used_at = datetime('now') WHERE token = ?`, link.token);
  await run(db, `INSERT INTO messages (customer_id, ro_id, direction, phone, body, kind, status, read_at) VALUES (?, ?, 'in', ?, ?, 'system', 'received', NULL)`,
    ro.customer_id, ro.id, toE164(ro.phone) || ro.phone || 'web', `Approved estimate #${ro.number} online as "${name}" (${approvedIds.length} approved, ${declinedIds.length} declined, total $${(t.total_cents / 100).toFixed(2)})`);
  return html(messagePage(s, 'Thank you, ' + name.split(' ')[0] + '!', `Your approval for $${(t.total_cents / 100).toFixed(2)} was sent to ${s.shop_name}. We'll text you with updates.`));
});

app.get('/p/:token', async (c) => {
  const link = await getLink(c.env.DB, c.req.param('token'), 'pay');
  const s = await loadSettings(c.env.DB);
  if (!link) return html(messagePage(s, 'This link has expired', 'Please call or text the shop for a new one.'), 404);
  const ro = await getRo(c.env.DB, link.ro_id);
  return html(payPage(s, ro, c.req.query('status') || ''));
});
app.post('/p/:token', async (c) => {
  const token = c.req.param('token');
  const link = await getLink(c.env.DB, token, 'pay');
  const s = await loadSettings(c.env.DB);
  if (!link) return html(messagePage(s, 'This link has expired', 'Please call or text the shop for a new one.'), 404);
  const ro = await getRo(c.env.DB, link.ro_id);
  if (ro.balance_cents <= 0) return c.redirect(`/p/${token}?status=paid`, 303);
  const origin = new URL(c.req.url).origin;
  const pay = payProvider(c.env);
  const co = await pay.createCheckout({
    roId: ro.id, roNumber: ro.number, amountCents: ro.balance_cents, email: ro.email || undefined,
    description: `${s.shop_name} invoice #${ro.number}`,
    successUrl: `${origin}/p/${token}?status=done`, cancelUrl: `${origin}/p/${token}?status=cancelled`,
  });
  await run(c.env.DB, 'INSERT INTO payment_sessions (ro_id, provider, provider_ref, amount_cents) VALUES (?, ?, ?, ?)', ro.id, co.provider, co.ref, ro.balance_cents);
  return c.redirect(co.url, 303);
});

// Built-in checkout for test mode only. Refuses to work once a real payment provider is set up.
app.get('/pay/test/:ref', async (c) => {
  if (payProvider(c.env).live) return c.text('Not found', 404);
  const sess = await first<any>(c.env.DB, `SELECT * FROM payment_sessions WHERE provider = 'test' AND provider_ref = ?`, c.req.param('ref'));
  if (!sess) return c.text('Not found', 404);
  return html(testPayPage(await loadSettings(c.env.DB), sess, c.req.query('back') || '/', c.req.query('cancel') || '/'));
});
app.post('/pay/test/:ref', async (c) => {
  if (payProvider(c.env).live) return c.text('Not found', 404);
  const form = await c.req.formData();
  const back = String(form.get('back') || '/');
  await completePayment(c.env, new URL(c.req.url).origin, 'test', c.req.param('ref'), 0);
  return c.redirect(back.startsWith('/') || back.startsWith(new URL(c.req.url).origin) ? back : '/', 303);
});

// Everything else is the web app.
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
