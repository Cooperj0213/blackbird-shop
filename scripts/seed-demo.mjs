// Adds 10 made-up demo customers, each with a vehicle and one repair order, through the app's own API.
// Usage: SHOP_URL=https://... SHOP_PASSWORD=... node scripts/seed-demo.mjs
// Phones use 314-555-01xx (reserved for fiction, can't reach a real person). Emails use example.com.
// Every demo customer has "DEMO" in notes so they're easy to find and remove later.
// Running it twice does nothing the second time.

const BASE = (process.env.SHOP_URL || 'http://localhost:8787').replace(/\/$/, '');
const PASSWORD = process.env.SHOP_PASSWORD;
if (!PASSWORD) { console.error('Set SHOP_PASSWORD'); process.exit(1); }

let cookie = '';
async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method, headers: { 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${data.error || ''}`);
  return data;
}

const RATE = 15000; // $150/hr, demo only
const L = (job, description, hours) => ({ job, kind: 'labor', description, quantity: hours, price_cents: RATE, taxable: false });
const P = (job, description, part_number, qty, cost, price) =>
  ({ job, kind: 'part', description, part_number, quantity: qty, cost_cents: cost, price_cents: price, taxable: true });
const F = (job, description, price) => ({ job, kind: 'fee', description, quantity: 1, price_cents: price, taxable: false });

const DEMO = [
  { c: { first_name: 'Marcus', last_name: 'Whitfield', phone: '(314) 555-0101', email: 'marcus.whitfield@example.com', address: '120 Elm St, O\'Fallon, MO' },
    v: { year: 2017, make: 'Ford', model: 'F-150', trim: 'XLT', engine: '3.5L V6', plate: 'DEMO01', color: 'Blue', mileage: 98450 },
    ro: { concern: 'Grinding noise when braking', mileage_in: 98450 }, status: 'estimate',
    lines: [L('Front brakes', 'Replace front pads and rotors', 1.8), P('Front brakes', 'Ceramic brake pads, front', 'DEMO-BP-101', 1, 4200, 8900),
      P('Front brakes', 'Brake rotor, front', 'DEMO-RT-102', 2, 5500, 11900)] },
  { c: { first_name: 'Linda', last_name: 'Kowalski', phone: '(314) 555-0102', email: 'linda.kowalski@example.com', address: '45 Oak Ridge Dr, St. Peters, MO' },
    v: { year: 2019, make: 'Honda', model: 'CR-V', trim: 'EX', engine: '1.5L I4 Turbo', plate: 'DEMO02', color: 'White', mileage: 61230 },
    ro: { concern: 'Oil change and tire rotation', mileage_in: 61230 }, status: 'estimate',
    lines: [L('Maintenance', 'Oil and filter change, rotate tires', 0.6), P('Maintenance', 'Synthetic oil 0W-20', 'DEMO-OIL-0W20', 4.4, 600, 1100),
      P('Maintenance', 'Oil filter', 'DEMO-OF-201', 1, 650, 1400)] },
  { c: { first_name: 'Derek', last_name: 'Simmons', phone: '(314) 555-0103', email: 'derek.simmons@example.com', address: '900 Main St, Wentzville, MO' },
    v: { year: 2014, make: 'Chevrolet', model: 'Silverado 1500', trim: 'LT', engine: '5.3L V8', plate: 'DEMO03', color: 'Black', mileage: 142800 },
    ro: { concern: 'Check engine light on, rough idle', mileage_in: 142800 }, status: 'approved',
    lines: [L('Diagnosis', 'Diagnose check engine light', 1.0), L('Ignition', 'Replace spark plugs and one coil', 1.5),
      P('Ignition', 'Spark plug', 'DEMO-SP-301', 8, 450, 1100), P('Ignition', 'Ignition coil', 'DEMO-IC-302', 1, 4800, 9900)] },
  { c: { first_name: 'Angela', last_name: 'Reyes', phone: '(314) 555-0104', email: 'angela.reyes@example.com', address: '33 Birch Ln, O\'Fallon, MO' },
    v: { year: 2016, make: 'Toyota', model: 'Camry', trim: 'SE', engine: '2.5L I4', plate: 'DEMO04', color: 'Silver', mileage: 112300 },
    ro: { concern: 'A/C blowing warm', mileage_in: 112300 }, status: 'approved',
    lines: [L('A/C', 'A/C performance check, evacuate and recharge', 1.2), P('A/C', 'R-134a refrigerant (lb)', 'DEMO-R134', 1.5, 1200, 3000),
      P('A/C', 'UV leak dye', 'DEMO-DYE', 1, 500, 1200)] },
  { c: { company: 'Midwest Plumbing Co. (demo)', first_name: 'Tom', last_name: 'Barrett', phone: '(314) 555-0105', email: 'fleet@example.com', address: '2100 Commerce Dr, O\'Fallon, MO' },
    v: { year: 2020, make: 'Ram', model: 'ProMaster 2500', engine: '3.6L V6', plate: 'DEMO05', color: 'White', mileage: 88700 },
    ro: { concern: 'Fleet service: brakes pulling right, oil change', mileage_in: 88700 }, status: 'in_progress',
    lines: [L('Maintenance', 'Oil and filter change', 0.5), P('Maintenance', 'Synthetic oil 5W-20', 'DEMO-OIL-5W20', 6, 600, 1100),
      L('Brakes', 'Replace front caliper (right)', 1.3), P('Brakes', 'Brake caliper, reman', 'DEMO-CAL-501', 1, 6500, 13900),
      F('Brakes', 'Brake fluid flush supplies', 2500)] },
  { c: { first_name: 'Kevin', last_name: 'O\'Brien', phone: '(314) 555-0106', email: 'kevin.obrien@example.com', address: '78 Pine Ct, Lake St. Louis, MO' },
    v: { year: 2012, make: 'Jeep', model: 'Wrangler', trim: 'Sport', engine: '3.6L V6', plate: 'DEMO06', color: 'Red', mileage: 156200 },
    ro: { concern: 'Clunk over bumps, front end', mileage_in: 156200 }, status: 'in_progress',
    lines: [L('Front end', 'Replace track bar and sway bar links', 2.0), P('Front end', 'Track bar', 'DEMO-TB-601', 1, 9500, 18900),
      P('Front end', 'Sway bar link', 'DEMO-SL-602', 2, 2200, 4900), L('Alignment', 'Four-wheel alignment', 1.0)] },
  { c: { first_name: 'Rachel', last_name: 'Nguyen', phone: '(314) 555-0107', email: 'rachel.nguyen@example.com', address: '510 Maple Ave, O\'Fallon, MO' },
    v: { year: 2018, make: 'Subaru', model: 'Outback', trim: 'Premium', engine: '2.5L H4', plate: 'DEMO07', color: 'Green', mileage: 79900 },
    ro: { concern: 'Oil leak, drips on garage floor', mileage_in: 79900 }, status: 'waiting_parts',
    lines: [L('Oil leak', 'Replace valve cover gaskets', 3.2), P('Oil leak', 'Valve cover gasket set', 'DEMO-VC-701', 2, 3800, 7900),
      P('Oil leak', 'Engine degreaser', 'DEMO-DG', 1, 700, 1500)] },
  { c: { first_name: 'Brian', last_name: 'Hughes', phone: '(314) 555-0108', email: 'brian.hughes@example.com', address: '12 Cedar Point, St. Charles, MO' },
    v: { year: 2015, make: 'Nissan', model: 'Altima', trim: '2.5 S', engine: '2.5L I4', plate: 'DEMO08', color: 'Gray', mileage: 128400 },
    ro: { concern: 'Battery dead twice this week', mileage_in: 128400 }, status: 'ready',
    lines: [L('Charging', 'Test battery and charging system, replace battery', 0.6), P('Charging', 'Battery, group 35', 'DEMO-BAT-35', 1, 12000, 21900),
      F('Charging', 'Battery core charge', 1800)] },
  { c: { first_name: 'Stephanie', last_name: 'Carter', phone: '(314) 555-0109', email: 'stephanie.carter@example.com', address: '205 Willow Way, O\'Fallon, MO' },
    v: { year: 2021, make: 'Hyundai', model: 'Tucson', trim: 'SEL', engine: '2.5L I4', plate: 'DEMO09', color: 'Blue', mileage: 42100 },
    ro: { concern: '40k service', mileage_in: 42100 }, status: 'invoiced',
    lines: [L('Maintenance', '40,000 mile service', 1.5), P('Maintenance', 'Engine air filter', 'DEMO-AF-901', 1, 1400, 2900),
      P('Maintenance', 'Cabin air filter', 'DEMO-CF-902', 1, 1300, 2900), P('Maintenance', 'Synthetic oil 0W-20', 'DEMO-OIL-0W20', 5, 600, 1100)] },
  { c: { first_name: 'James', last_name: 'Patterson', phone: '(314) 555-0110', email: 'james.patterson@example.com', address: '67 Hilltop Rd, Wentzville, MO' },
    v: { year: 2013, make: 'BMW', model: '328i', engine: '2.0L I4 Turbo', plate: 'DEMO10', color: 'Black', mileage: 134600 },
    ro: { concern: 'Coolant leak, temp gauge rising', mileage_in: 134600 }, status: 'paid',
    lines: [L('Cooling', 'Replace water pump and thermostat', 2.4), P('Cooling', 'Electric water pump', 'DEMO-WP-1001', 1, 32000, 52900),
      P('Cooling', 'Thermostat', 'DEMO-TS-1002', 1, 6500, 12900), P('Cooling', 'BMW coolant (gal)', 'DEMO-CL', 1.5, 2200, 4200)] },
];

const statusPath = ['approved', 'in_progress', 'waiting_parts', 'ready', 'invoiced'];

await api('POST', '/api/login', { password: PASSWORD });
const existing = await api('GET', '/api/customers');
if (existing.some((c) => String(c.notes || '').includes('DEMO'))) {
  console.log('Demo customers already exist. Nothing added.');
  process.exit(0);
}

let techs = (await api('GET', '/api/employees')).filter((e) => e.active && e.role === 'tech');
if (!techs.length) {
  for (const name of ['Demo Tech 1', 'Demo Tech 2']) await api('POST', '/api/employees', { name, role: 'tech' });
  techs = (await api('GET', '/api/employees')).filter((e) => e.active && e.role === 'tech');
}

const promised = (days) => { const d = new Date(Date.now() + days * 864e5); d.setHours(17, 0, 0, 0); return d.toISOString().slice(0, 16).replace('T', ' '); };

for (const [i, d] of DEMO.entries()) {
  const { id: customer_id } = await api('POST', '/api/customers', { text_ok: 1, notes: 'DEMO data, safe to delete', ...d.c });
  const { id: vehicle_id } = await api('POST', '/api/vehicles', { customer_id, notes: 'DEMO', ...d.v });
  const ro = await api('POST', '/api/ros', { vehicle_id, ...d.ro, promised_at: promised(i % 3) });
  for (const line of d.lines) await api('POST', `/api/ros/${ro.id}/lines`, line);
  if (d.status !== 'estimate') await api('PUT', `/api/ros/${ro.id}`, { tech_id: techs[i % techs.length].id });
  const target = d.status === 'paid' ? 'invoiced' : d.status;
  for (const s of statusPath) {
    if (d.status === 'estimate') break;
    await api('POST', `/api/ros/${ro.id}/status`, { status: s });
    if (s === target) break;
  }
  if (d.status === 'paid') {
    const full = await api('GET', `/api/ros/${ro.id}`);
    await api('POST', `/api/ros/${ro.id}/payments`, { amount_cents: full.balance_cents, method: 'card', reference: 'DEMO' });
  }
  console.log(`RO #${ro.number}  ${d.c.first_name} ${d.c.last_name}  ${d.v.year} ${d.v.make} ${d.v.model}  -> ${d.status}`);
}
console.log('Done: 10 demo customers, vehicles and repair orders added.');
