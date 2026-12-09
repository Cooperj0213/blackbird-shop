// Blackbird Shop - front end. Plain JS, no build step.
'use strict';

const $app = document.getElementById('app');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const money = (c) => (Number(c || 0) / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const toCents = (v) => { const n = Number(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
const dollars = (c) => (Number(c || 0) / 100).toFixed(2);
const fmtDate = (s) => (s ? new Date(s.replace(' ', 'T') + (s.includes('Z') || s.length <= 10 ? '' : 'Z')).toLocaleString() : '');
const custName = (r) => [r.first_name, r.last_name].filter(Boolean).join(' ') || r.company || '(no name)';
const vehName = (r) => [r.year, r.make, r.model].filter(Boolean).join(' ') || '(vehicle)';
const STATUS_LABEL = { estimate: 'Estimate', approved: 'Approved', in_progress: 'In progress', waiting_parts: 'Waiting on parts', ready: 'Ready for pickup', invoiced: 'Invoiced', paid: 'Paid', declined: 'Declined' };
const pill = (s) => `<span class="pill ${esc(s)}">${esc(STATUS_LABEL[s] || s)}</span>`;

function toast(msg, isError) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = 'toast' + (isError ? ' error' : ''); t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), isError ? 6000 : 2500);
}

async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {} };
  if (opts.body !== undefined) {
    if (typeof opts.body === 'string') { init.body = opts.body; init.headers['content-type'] = 'text/plain'; }
    else { init.body = JSON.stringify(opts.body); init.headers['content-type'] = 'application/json'; }
  }
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') { location.hash = '#/login'; throw new Error('Please sign in'); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const formData = (form) => Object.fromEntries(new FormData(form).entries());
function on(sel, ev, fn) { $app.querySelectorAll(sel).forEach((el) => el.addEventListener(ev, async (e) => { try { await fn(e, el); } catch (err) { toast(err.message, true); } })); }

let employees = [];
async function loadEmployees() { employees = await api('/api/employees'); return employees; }
const empOptions = (role, selected) => `<option value="">-</option>` + employees.filter((e) => e.active && (!role || e.role === role || e.role === 'owner'))
  .map((e) => `<option value="${e.id}" ${Number(selected) === e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('');

// ---------------- router ----------------
const routes = [
  [/^#\/login$/, viewLogin],
  [/^#\/wip$/, viewWip],
  [/^#\/board$/, viewBoard],
  [/^#\/customers$/, viewCustomers],
  [/^#\/customers\/new$/, viewCustomerNew],
  [/^#\/customers\/(\d+)$/, viewCustomer],
  [/^#\/ro\/(\d+)$/, viewRo],
  [/^#\/schedule$/, viewSchedule],
  [/^#\/texts$/, viewTexts],
  [/^#\/texts\/(.+)$/, viewTexts],
  [/^#\/clock$/, viewClock],
  [/^#\/reports$/, viewReports],
  [/^#\/settings$/, viewSettings],
];
async function route() {
  const hash = location.hash || '#/wip';
  document.body.classList.toggle('dashboard', hash.startsWith('#/board') || hash.startsWith('#/wip'));
  document.body.classList.toggle('wide', hash.startsWith('#/wip'));
  document.body.classList.toggle('login-page', hash.startsWith('#/login'));
  document.querySelector('.topbar').style.display = hash.startsWith('#/login') ? 'none' : '';
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', hash.startsWith(a.getAttribute('href'))));
  if (!hash.startsWith('#/login')) refreshUnread();
  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (m) { try { await fn(...m.slice(1)); } catch (err) { $app.innerHTML = `<div class="panel">${esc(err.message)}</div>`; } return; }
  }
  location.hash = '#/wip';
}
window.addEventListener('hashchange', route);

// ---------------- login ----------------
function viewLogin() {
  $app.innerHTML = `<div class="panel login"><img src="/emblem.png" alt="Blackbird Motor Works"><h1>Shop sign in</h1>
    <form id="f"><label>Shop password</label><input type="password" name="password" autofocus required>
    <p><button>Sign in</button></p></form></div>`;
  on('#f', 'submit', async (e) => { e.preventDefault(); await api('/api/login', { method: 'POST', body: formData(e.target) }); location.hash = '#/wip'; });
}


// ---------------- work in progress (list view, the landing screen) ----------------
const ICON = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
  book: '<path d="M4 4h7a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H4zM20 4h-6M20 4v14h-6"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  cards: '<rect x="3" y="4" width="5" height="16"/><rect x="10" y="4" width="5" height="10"/><rect x="17" y="4" width="4" height="13"/>',
};
const icon = (k) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON[k]}</svg>`;
const OPEN_STATUSES = ['estimate', 'approved', 'in_progress', 'waiting_parts', 'ready'];
const TYPE_OF = (s) => (s === 'estimate' || s === 'declined' ? 'EST' : s === 'invoiced' || s === 'paid' ? 'INV' : 'RO');
const WIP_COLS = [
  { k: 'type', label: 'Type', get: (r) => TYPE_OF(r.status) },
  { k: 'number', label: 'Number', get: (r) => r.number, num: true },
  { k: 'customer', label: 'Customer', get: (r) => [r.last_name, r.first_name].filter(Boolean).join(', ') || r.company },
  { k: 'phone', label: 'Phone', get: (r) => r.phone },
  { k: 'plate', label: 'Plate', get: (r) => r.plate },
  { k: 'color', label: 'Color', get: (r) => r.color },
  { k: 'vin', label: 'VIN', get: (r) => r.vin },
  { k: 'vehicle', label: 'Vehicle', get: (r) => vehName(r) },
  { k: 'concern', label: 'Concern', get: (r) => r.concern },
  { k: 'promised', label: 'Promised', get: (r) => r.promised_at || '' },
  { k: 'writer', label: 'Writer', get: (r) => r.advisor_name || '' },
  { k: 'tech', label: 'Tech', get: (r) => r.tech_name || '' },
  { k: 'status', label: 'Status', get: (r) => STATUS_LABEL[r.status] },
  { k: 'in', label: 'Time in', get: (r) => r.created_at },
  { k: 'total', label: 'Total', get: (r) => r.total_cents, num: true },
];
const wipState = JSON.parse(localStorage.getItem('bb_wip') || '{"sort":"number","dir":-1,"filter":"","showInv":true,"hidden":["phone","color","concern"]}');
const saveWip = () => localStorage.setItem('bb_wip', JSON.stringify({ ...wipState, sel: undefined }));

async function viewWip() {
  const [ros, settings] = await Promise.all([api('/api/ros?status=estimate,approved,in_progress,waiting_parts,ready,invoiced'), api('/api/settings'), loadEmployees()]);
  const shortDate = (s) => { if (!s) return ''; const d = new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z'); return d.toLocaleDateString([], { month: 'numeric', day: 'numeric', year: '2-digit' }) + ' ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
  const cols = WIP_COLS.filter((c) => !wipState.hidden.includes(c.k));
  const draw = () => {
    const f = wipState.filter.toLowerCase();
    let rows = ros.filter((r) => wipState.showInv || r.status !== 'invoiced');
    if (f) rows = rows.filter((r) => WIP_COLS.some((c) => String(c.get(r) ?? '').toLowerCase().includes(f)));
    const col = WIP_COLS.find((c) => c.k === wipState.sort) || WIP_COLS[1];
    rows.sort((a, b) => { const x = col.get(a) ?? '', y = col.get(b) ?? ''; return (col.num ? x - y : String(x).localeCompare(String(y))) * wipState.dir; });
    const cell = (c, r) => {
      if (c.k === 'type') return `<span class="tbadge ${TYPE_OF(r.status)}">${TYPE_OF(r.status)}</span>`;
      if (c.k === 'status') return r.status === 'invoiced' ? `<span class="pill invoiced">Invoiced${r.paid_cents ? ' (part paid)' : ''}</span>`
        : `<select class="cell-status" data-id="${r.id}">${OPEN_STATUSES.map((s) => `<option value="${s}" ${s === r.status ? 'selected' : ''}>${STATUS_LABEL[s]}</option>`).join('')}</select>`;
      if (c.k === 'tech') return r.status === 'invoiced' ? esc(r.tech_name || '') : `<select class="cell-tech" data-id="${r.id}">${empOptions('tech', r.tech_id)}</select>`;
      if (c.k === 'promised') { const late = r.promised_at && new Date(r.promised_at) < new Date() && r.status !== 'invoiced'; return `<span class="${late ? 'late' : ''}">${esc(shortDate(r.promised_at))}</span>`; }
      if (c.k === 'in') return esc(shortDate(r.created_at));
      if (c.k === 'total') return r.line_count ? money(r.status === 'invoiced' ? r.total_cents - r.paid_cents : r.total_cents) : '';
      if (c.k === 'vin') return `<span class="mono">${esc(r.vin)}</span>`;
      return esc(c.get(r));
    };
    $app.querySelector('#grid').innerHTML = `<table class="wip"><thead><tr>${cols.map((c) => `<th data-k="${c.k}" class="${c.num ? 'num' : ''}">${c.label}${wipState.sort === c.k ? (wipState.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr data-id="${r.id}" class="${r.id === wipState.sel ? 'sel' : ''} st-${r.status}">${cols.map((c) => `<td class="${c.num ? 'num' : ''}">${cell(c, r)}</td>`).join('')}</tr>`).join('') ||
      `<tr><td colspan="${cols.length}" class="muted" style="padding:24px;text-align:center">No open work. Start one with New ticket.</td></tr>`}</tbody></table>`;
    $app.querySelector('#count').textContent = `${rows.length} of ${ros.length} tickets` + (wipState.sel ? ` · #${(ros.find((r) => r.id === wipState.sel) || {}).number || ''} selected` : '');
    $app.querySelectorAll('.wipactions button[data-need]').forEach((b) => (b.disabled = !wipState.sel));
    $app.querySelectorAll('th[data-k]').forEach((th) => th.addEventListener('click', () => {
      if (wipState.sort === th.dataset.k) wipState.dir *= -1; else { wipState.sort = th.dataset.k; wipState.dir = 1; } saveWip(); draw();
    }));
    $app.querySelectorAll('tbody tr[data-id]').forEach((tr) => {
      tr.addEventListener('click', (e) => { if (e.target.closest('select')) return; wipState.sel = Number(tr.dataset.id); draw(); });
      tr.addEventListener('dblclick', (e) => { if (!e.target.closest('select')) location.hash = `#/ro/${tr.dataset.id}`; });
    });
    $app.querySelectorAll('.cell-status').forEach((sel) => sel.addEventListener('change', async () => {
      try { const r = await api(`/api/ros/${sel.dataset.id}/status`, { method: 'POST', body: { status: sel.value } }); Object.assign(ros.find((x) => x.id === r.id), { status: r.status }); toast('Status updated'); }
      catch (err) { toast(err.message, true); } draw();
    }));
    $app.querySelectorAll('.cell-tech').forEach((sel) => sel.addEventListener('change', async () => {
      try { await api(`/api/ros/${sel.dataset.id}`, { method: 'PUT', body: { tech_id: sel.value ? Number(sel.value) : null } });
        Object.assign(ros.find((x) => x.id === Number(sel.dataset.id)), { tech_id: sel.value ? Number(sel.value) : null, tech_name: sel.selectedOptions[0].textContent }); toast('Tech assigned'); }
      catch (err) { toast(err.message, true); } draw();
    }));
  };
  $app.innerHTML = `
    <div class="wipbar">
      <a href="#/customers" title="Start a new estimate or repair order">${icon('plus')}<span>New ticket</span></a>
      <a href="#/customers">${icon('person')}<span>Customers</span></a>
      <a href="#/schedule">${icon('cal')}<span>Schedule</span></a>
      <a href="#/texts" class="has-badge">${icon('chat')}<span>Texts</span><i class="unread-badge" hidden></i></a>
      <a href="#/clock">${icon('clock')}<span>Time clock</span></a>
      <a href="#/reports">${icon('chart')}<span>Reports</span></a>
      <a href="#/board">${icon('cards')}<span>Card board</span></a>
      <a href="#/settings">${icon('gear')}<span>Settings</span></a>
      ${settings.repair_info_url ? `<a href="${esc(settings.repair_info_url)}" target="_blank" rel="noopener">${icon('book')}<span>Repair info</span></a>` : ''}
      <span class="spacer"></span>
      <input id="wipfilter" placeholder="Find (name, plate, VIN, RO #...)" value="${esc(wipState.filter)}">
    </div>
    <div class="panel wippanel"><div id="grid"></div></div>
    <div class="wipactions">
      <label class="chk"><input type="checkbox" id="showinv" ${wipState.showInv ? 'checked' : ''}> Show unpaid invoices</label>
      <details class="colpick"><summary>Columns</summary><div class="colmenu">${WIP_COLS.map((c) => `<label class="chk"><input type="checkbox" data-col="${c.k}" ${wipState.hidden.includes(c.k) ? '' : 'checked'}> ${c.label}</label>`).join('')}</div></details>
      <span id="count" class="muted"></span><span class="spacer"></span>
      <button class="secondary" data-act="appt">Appointment</button>
      <button class="secondary" data-need data-act="pay">Payment</button>
      <button class="secondary" data-need data-act="print">Print</button>
      <button data-need data-act="open">Detail</button>
    </div>`;
  let t; $app.querySelector('#wipfilter').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { wipState.filter = e.target.value; saveWip(); draw(); }, 150); });
  $app.querySelector('#showinv').addEventListener('change', (e) => { wipState.showInv = e.target.checked; saveWip(); draw(); });
  $app.querySelectorAll('[data-col]').forEach((cb) => cb.addEventListener('change', () => {
    wipState.hidden = WIP_COLS.filter((c) => !$app.querySelector(`[data-col="${c.k}"]`).checked).map((c) => c.k); saveWip(); viewWip();
  }));
  $app.querySelectorAll('.wipactions button').forEach((b) => b.addEventListener('click', () => {
    const id = wipState.sel;
    if (b.dataset.act === 'appt') location.hash = '#/schedule';
    else if (id && b.dataset.act === 'open') location.hash = `#/ro/${id}`;
    else if (id && b.dataset.act === 'pay') { location.hash = `#/ro/${id}`; setTimeout(() => document.getElementById('pay')?.scrollIntoView({ behavior: 'smooth' }), 600); }
    else if (id && b.dataset.act === 'print') { location.hash = `#/ro/${id}`; setTimeout(() => window.print(), 900); }
  }));
  // Keyboard: arrows move the selection, Enter opens it, typing jumps to Find.
  document.onkeydown = (e) => {
    if (location.hash !== '#/wip' && location.hash !== '') return;
    if (e.target.matches('input, select, textarea')) return;
    const ids = [...$app.querySelectorAll('tbody tr[data-id]')].map((tr) => Number(tr.dataset.id));
    const i = ids.indexOf(wipState.sel);
    if (e.key === 'ArrowDown') { wipState.sel = ids[Math.min(ids.length - 1, i + 1)]; draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { wipState.sel = ids[Math.max(0, i - 1)]; draw(); e.preventDefault(); }
    else if (e.key === 'Enter' && wipState.sel) location.hash = `#/ro/${wipState.sel}`;
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) $app.querySelector('#wipfilter').focus();
  };
  if (wipState.sel && !ros.some((r) => r.id === wipState.sel)) wipState.sel = undefined;
  draw();
}

// ---------------- job board ----------------
async function viewBoard() {
  const ros = await api('/api/ros?status=estimate,approved,in_progress,waiting_parts,ready');
  const cols = ['estimate', 'approved', 'in_progress', 'waiting_parts', 'ready'];
  $app.innerHTML = `<div class="toolbar"><h1 style="margin:0">Job board</h1><span class="spacer"></span>
      <a class="btn secondary" href="#/wip">List view</a> <a class="btn" href="#/customers">+ New repair order</a></div>
    <div class="board">${cols.map((s) => `<div class="col"><h3>${STATUS_LABEL[s]} (${ros.filter((r) => r.status === s).length})</h3>
      ${ros.filter((r) => r.status === s).map((r) => `<div class="card" data-id="${r.id}"><b>#${r.number} ${esc(vehName(r))}</b>
        <span class="muted">${esc(custName(r))}</span><br>${esc((r.concern || '').slice(0, 70))}
        ${r.tech_name ? `<br><span class="muted">Tech: ${esc(r.tech_name)}</span>` : ''}
        ${r.promised_at ? `<br><span class="muted">Promised ${esc(fmtDate(r.promised_at))}</span>` : ''}</div>`).join('')}</div>`).join('')}</div>`;
  on('.card', 'click', (e, el) => (location.hash = `#/ro/${el.dataset.id}`));
}

// ---------------- customers ----------------
async function viewCustomers() {
  $app.innerHTML = `<div class="toolbar"><h1 style="margin:0">Customers</h1><span class="spacer"></span><a class="btn" href="#/customers/new">+ New customer</a></div>
    <div class="panel"><input id="q" placeholder="Search name, phone, email, VIN, plate, make/model" autofocus><div id="results"></div></div>`;
  const render = async (q) => {
    const box = document.getElementById('results');
    if (q.length < 2) {
      const list = await api('/api/customers');
      box.innerHTML = custTable(list, 'Newest customers');
    } else {
      const r = await api('/api/search?q=' + encodeURIComponent(q));
      box.innerHTML = custTable(r.customers, 'Customers') + (r.vehicles.length ? `<h2 style="margin-top:16px">Vehicles</h2><table><tr><th>Vehicle</th><th>VIN</th><th>Plate</th><th>Owner</th></tr>
        ${r.vehicles.map((v) => `<tr class="clickable" data-cust="${v.customer_id}"><td>${esc(vehName(v))}</td><td>${esc(v.vin)}</td><td>${esc(v.plate)}</td><td>${esc(custName(v))}</td></tr>`).join('')}</table>` : '');
    }
    box.querySelectorAll('[data-cust]').forEach((tr) => tr.addEventListener('click', () => (location.hash = `#/customers/${tr.dataset.cust}`)));
  };
  let t; document.getElementById('q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => render(e.target.value.trim()).catch((err) => toast(err.message, true)), 250); });
  await render('');
}
const custTable = (list, title) => `<h2 style="margin-top:12px">${title}</h2>` + (list.length ? `<table><tr><th>Name</th><th>Phone</th><th>Email</th></tr>
  ${list.map((c) => `<tr class="clickable" data-cust="${c.id}"><td>${esc(custName(c))}${c.company && c.last_name ? ` <span class="muted">(${esc(c.company)})</span>` : ''}</td><td>${esc(c.phone)}</td><td>${esc(c.email)}</td></tr>`).join('')}</table>` : '<p class="muted">None found.</p>');

const customerFields = (c = {}) => `<div class="row">
  <div><label>First name</label><input name="first_name" value="${esc(c.first_name)}"></div>
  <div><label>Last name</label><input name="last_name" value="${esc(c.last_name)}"></div>
  <div><label>Company</label><input name="company" value="${esc(c.company)}"></div></div>
  <div class="row"><div><label>Phone</label><input name="phone" value="${esc(c.phone)}"></div>
  <div><label>Email</label><input name="email" type="email" value="${esc(c.email)}"></div>
  <div><label><input type="checkbox" name="text_ok" ${c.text_ok ? 'checked' : ''} style="width:auto"> OK to text</label></div></div>
  <div class="row"><div><label>Address</label><input name="address" value="${esc(c.address)}"></div></div>
  <div class="row"><div><label>Notes</label><textarea name="notes">${esc(c.notes)}</textarea></div></div>`;

function viewCustomerNew() {
  $app.innerHTML = `<h1>New customer</h1><form id="f" class="panel">${customerFields()}<p><button>Save customer</button></p></form>`;
  on('#f', 'submit', async (e) => {
    e.preventDefault(); const b = formData(e.target); b.text_ok = !!b.text_ok;
    const r = await api('/api/customers', { method: 'POST', body: b }); location.hash = `#/customers/${r.id}`;
  });
}

async function viewCustomer(id) {
  const [c] = await Promise.all([api(`/api/customers/${id}`), loadEmployees()]);
  $app.innerHTML = `<h1>${esc(custName(c))}</h1>
    <div class="grid2">
      <form id="cust" class="panel"><h2>Contact</h2>${customerFields(c)}<button>Save</button></form>
      <div>
        <div class="panel"><h2>Vehicles</h2>
          ${c.vehicles.length ? `<table>${c.vehicles.map((v) => `<tr><td><b>${esc(vehName(v))}</b> ${esc(v.engine)}<br><span class="muted">VIN ${esc(v.vin || '-')} · Plate ${esc(v.plate || '-')} · ${v.mileage ? esc(v.mileage.toLocaleString()) + ' mi' : ''}</span></td>
            <td class="num"><button class="small newro" data-vid="${v.id}" data-miles="${v.mileage || ''}">New RO</button></td></tr>`).join('')}</table>` : '<p class="muted">No vehicles yet.</p>'}
        </div>
        <form id="veh" class="panel"><h2>Add vehicle</h2>
          <div class="row"><div style="flex:3"><label>VIN</label><input name="vin" maxlength="17" style="text-transform:uppercase"></div>
            <div style="flex:1"><button type="button" class="secondary" id="decode">Look up VIN</button></div></div>
          <div class="row"><div><label>Year</label><input name="year" type="number"></div><div><label>Make</label><input name="make"></div><div><label>Model</label><input name="model"></div></div>
          <div class="row"><div><label>Trim</label><input name="trim"></div><div><label>Engine</label><input name="engine"></div></div>
          <div class="row"><div><label>Plate</label><input name="plate"></div><div><label>Color</label><input name="color"></div><div><label>Mileage</label><input name="mileage" type="number"></div></div>
          <p><button>Add vehicle</button></p></form>
      </div>
    </div>
    <div class="panel"><h2>Repair history</h2>
      ${c.ros.length ? `<table><tr><th>RO</th><th>Date</th><th>Vehicle</th><th>Concern</th><th>Status</th><th class="num">Total</th></tr>
        ${c.ros.map((r) => `<tr class="clickable" data-ro="${r.id}"><td>#${r.number}</td><td>${esc(fmtDate(r.created_at))}</td><td>${esc(vehName(r))}</td><td>${esc(r.concern)}</td><td>${pill(r.status)}</td><td class="num">${['invoiced', 'paid'].includes(r.status) ? money(r.total_cents) : ''}</td></tr>`).join('')}</table>` : '<p class="muted">No repair orders yet.</p>'}
    </div>`;
  on('#cust', 'submit', async (e) => { e.preventDefault(); const b = formData(e.target); b.text_ok = !!b.text_ok; await api(`/api/customers/${id}`, { method: 'PUT', body: b }); toast('Saved'); });
  on('#decode', 'click', async () => {
    const f = document.getElementById('veh'); const vin = f.vin.value.trim();
    const d = await api('/api/vin/' + encodeURIComponent(vin));
    for (const k of ['year', 'make', 'model', 'trim', 'engine']) if (d[k]) f[k].value = d[k];
    f.vin.value = d.vin; toast(d.error ? 'Decoded with a warning: ' + d.error : 'VIN decoded');
  });
  on('#veh', 'submit', async (e) => {
    e.preventDefault(); const b = formData(e.target); b.customer_id = Number(id);
    b.year = b.year ? Number(b.year) : null; b.mileage = b.mileage ? Number(b.mileage) : null; b.vin = (b.vin || '').toUpperCase();
    await api('/api/vehicles', { method: 'POST', body: b }); toast('Vehicle added'); viewCustomer(id);
  });
  on('.newro', 'click', async (e, el) => {
    const concern = prompt('Customer concern (what they say is wrong)?'); if (concern === null) return;
    const miles = prompt('Mileage in?', el.dataset.miles || '');
    const r = await api('/api/ros', { method: 'POST', body: { vehicle_id: Number(el.dataset.vid), concern, mileage_in: miles ? Number(miles) : null } });
    location.hash = `#/ro/${r.id}`;
  });
  on('[data-ro]', 'click', (e, el) => (location.hash = `#/ro/${el.dataset.ro}`));
}

// ---------------- repair order ----------------
async function viewRo(id) {
  const [ro, settings] = await Promise.all([api(`/api/ros/${id}`), api('/api/settings'), loadEmployees()]);
  renderRo(ro, settings);
}

function renderRo(ro, settings) {
  const locked = ['invoiced', 'paid'].includes(ro.status);
  const jobs = [...new Set(ro.lines.map((l) => l.job || ''))];
  const isEstimate = ['estimate', 'approved', 'declined'].includes(ro.status);
  const docTitle = locked ? 'INVOICE' : isEstimate ? 'ESTIMATE' : 'REPAIR ORDER';
  const next = { estimate: ['approved', 'declined'], approved: ['in_progress'], in_progress: ['waiting_parts', 'ready'], waiting_parts: ['in_progress', 'ready'], ready: ['invoiced'], invoiced: ['ready'], paid: [], declined: ['estimate'] }[ro.status] || [];
  const lineRow = (l) => `<tr class="${l.approved ? '' : 'declined'}">
      <td>${esc(l.kind)}</td><td>${esc(l.description)}${l.part_number ? ` <span class="muted">#${esc(l.part_number)}</span>` : ''}${l.tech_name ? `<br><span class="muted">${esc(l.tech_name)}</span>` : ''}</td>
      <td class="num">${esc(l.quantity)}${l.kind === 'labor' ? ' h' : ''}</td><td class="num">${money(l.price_cents)}</td>
      <td class="num">${money(Math.round(l.quantity * l.price_cents))}</td>
      <td class="num no-print">${locked ? '' : `<button class="small secondary toggle" data-id="${l.id}">${l.approved ? 'Decline' : 'Approve'}</button> <button class="small danger del" data-id="${l.id}">✕</button>`}</td></tr>`;
  const t = ro.totals;
  $app.innerHTML = `
    <div class="invoice-only"><img src="/emblem.png" alt="" style="float:right"><h1>${esc(settings.shop_name)}</h1><p>${esc(settings.shop_address)}<br>${esc(settings.shop_phone)}</p></div>
    <div class="toolbar"><h1 style="margin:0">${docTitle} #${ro.number}</h1> ${pill(ro.status)}<span class="spacer"></span>
      <span class="no-print">${next.map((s) => `<button class="secondary status" data-s="${s}">${s === 'ready' && ro.status === 'invoiced' ? 'Reopen' : 'Mark ' + esc(STATUS_LABEL[s])}</button>`).join(' ')}
      <button class="secondary" onclick="window.print()">Print</button></span></div>
    <div class="grid2">
      <div class="panel"><h2>Customer</h2><a href="#/customers/${ro.customer_id}" class="no-print">${esc(custName(ro))}</a><span class="invoice-only">${esc(custName(ro))}</span>
        <br>${esc(ro.phone)}<br>${esc(ro.email)}<br>${esc(ro.address)}</div>
      <div class="panel"><h2>Vehicle</h2><b>${esc(vehName(ro))}</b> ${esc(ro.engine)}<br>VIN ${esc(ro.vin || '-')}<br>Plate ${esc(ro.plate || '-')}
        <br>Miles in ${ro.mileage_in ? esc(ro.mileage_in.toLocaleString()) : '-'}${ro.mileage_out ? ` · out ${esc(ro.mileage_out.toLocaleString())}` : ''}
        <br><span class="muted">Opened ${esc(fmtDate(ro.created_at))}</span></div>
    </div>
    <form id="hdr" class="panel no-print"><div class="row">
      <div><label>Service writer</label><select name="advisor_id">${empOptions('advisor', ro.advisor_id)}</select></div>
      <div><label>Tech</label><select name="tech_id">${empOptions('tech', ro.tech_id)}</select></div>
      <div><label>Promised</label><input type="datetime-local" name="promised_at" value="${esc((ro.promised_at || '').slice(0, 16))}"></div>
      <div><label>Miles out</label><input type="number" name="mileage_out" value="${esc(ro.mileage_out ?? '')}"></div></div>
      <div class="row"><div><label>Concern</label><textarea name="concern">${esc(ro.concern)}</textarea></div>
        <div><label>Cause</label><textarea name="cause">${esc(ro.cause)}</textarea></div>
        <div><label>Correction</label><textarea name="correction">${esc(ro.correction)}</textarea></div></div>
      <div class="row"><div><label>Tech notes (internal)</label><textarea name="tech_notes">${esc(ro.tech_notes)}</textarea></div></div>
      <button>Save details</button></form>
    <div class="panel invoice-only"><b>Concern:</b> ${esc(ro.concern)}<br><b>Cause:</b> ${esc(ro.cause)}<br><b>Correction:</b> ${esc(ro.correction)}</div>
    <div class="panel"><h2>Work</h2>
      <table><tr><th>Type</th><th>Description</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Amount</th><th class="no-print"></th></tr>
      ${jobs.map((j) => `${j ? `<tr class="job-head"><td colspan="6">${esc(j)}</td></tr>` : ''}${ro.lines.filter((l) => (l.job || '') === j).map(lineRow).join('')}`).join('')}
      </table>
      ${locked ? '' : `<form id="line" class="no-print" style="margin-top:12px"><div class="row">
        <div><label>Job</label><input name="job" list="jobs" placeholder="e.g. Front brakes"><datalist id="jobs">${jobs.filter(Boolean).map((j) => `<option value="${esc(j)}">`).join('')}</datalist></div>
        <div style="flex:0 0 110px"><label>Type</label><select name="kind"><option value="labor">Labor</option><option value="part">Part</option><option value="fee">Fee</option><option value="sublet">Sublet</option></select></div>
        <div style="flex:2"><label>Description</label><input name="description" required></div>
        <div class="partonly"><label>Part #</label><input name="part_number"></div></div>
        <div class="row">
        <div><label id="qtylbl">Hours</label><input name="quantity" type="number" step="0.01" value="1" required></div>
        <div class="partonly"><label>Unit cost</label><input name="cost" type="number" step="0.01"></div>
        <div><label id="pricelbl">Rate</label><input name="price" type="number" step="0.01" required></div>
        <div class="laboronly"><label>Tech</label><select name="tech_id">${empOptions('tech', ro.tech_id)}</select></div>
        <div style="flex:0 0 90px"><label><input type="checkbox" name="taxable" checked style="width:auto"> Taxable</label></div>
        <div style="flex:0 0 auto"><button>Add line</button></div></div></form>`}
      <table class="totals" style="margin-top:12px">
        <tr><td>Labor</td><td class="num">${money(t.labor_cents)}</td></tr>
        <tr><td>Parts</td><td class="num">${money(t.parts_cents)}</td></tr>
        ${t.fees_cents ? `<tr><td>Fees / sublet</td><td class="num">${money(t.fees_cents)}</td></tr>` : ''}
        ${t.supplies_cents ? `<tr><td>Shop supplies</td><td class="num">${money(t.supplies_cents)}</td></tr>` : ''}
        <tr><td>Tax</td><td class="num">${money(t.tax_cents)}</td></tr>
        <tr class="grand"><td>Total</td><td class="num">${money(t.total_cents)}</td></tr>
        ${ro.paid_cents ? `<tr><td>Paid</td><td class="num">${money(ro.paid_cents)}</td></tr><tr class="grand"><td>Balance</td><td class="num">${money(ro.balance_cents)}</td></tr>` : ''}
      </table>
      ${!locked && t.gross_profit_cents !== undefined ? `<p class="muted no-print">Gross profit on this RO: ${money(t.gross_profit_cents)} (${t.total_cents - t.tax_cents ? Math.round((t.gross_profit_cents / (t.total_cents - t.tax_cents)) * 100) : 0}%)</p>` : ''}
    </div>
    ${textPanel(ro)}
    <div class="panel"><h2>Payments</h2>
      ${ro.payments.length ? `<table>${ro.payments.map((p) => `<tr><td>${esc(fmtDate(p.paid_at))}</td><td>${esc(p.method)} ${esc(p.reference)}</td><td class="num">${money(p.amount_cents)}</td>
        <td class="num no-print"><button class="small danger delpay" data-id="${p.id}">Remove</button></td></tr>`).join('')}</table>` : '<p class="muted">No payments yet.</p>'}
      ${ro.status !== 'paid' ? `<form id="pay" class="row no-print" style="margin-top:8px"><div><label>Amount</label><input name="amount" type="number" step="0.01" value="${ro.balance_cents > 0 ? dollars(ro.balance_cents) : ''}" required></div>
        <div><label>Method</label><select name="method"><option>card</option><option>cash</option><option>check</option><option>other</option></select></div>
        <div><label>Reference</label><input name="reference" placeholder="last 4, check #"></div><div style="flex:0 0 auto"><button>Record payment</button></div></form>` : ''}
    </div>
    ${ro.time.length ? `<div class="panel no-print"><h2>Tech time on this RO</h2><table>${ro.time.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(fmtDate(x.started_at))}</td><td>${x.ended_at ? esc(fmtDate(x.ended_at)) : '<b>on the clock</b>'}</td></tr>`).join('')}</table></div>` : ''}
    <p class="invoice-only">${esc(settings.invoice_footer)}</p>`;

  const refresh = (r) => renderRo(r, settings);
  wireTextPanel(ro, refresh);
  on('.status', 'click', async (e, el) => refresh(await api(`/api/ros/${ro.id}/status`, { method: 'POST', body: { status: el.dataset.s } })));
  on('#hdr', 'submit', async (e) => {
    e.preventDefault(); const b = formData(e.target);
    b.advisor_id = b.advisor_id ? Number(b.advisor_id) : null; b.tech_id = b.tech_id ? Number(b.tech_id) : null;
    b.mileage_out = b.mileage_out ? Number(b.mileage_out) : null;
    refresh(await api(`/api/ros/${ro.id}`, { method: 'PUT', body: b })); toast('Saved');
  });
  const lf = document.getElementById('line');
  if (lf) {
    const sync = () => {
      const k = lf.kind.value;
      lf.querySelectorAll('.partonly').forEach((x) => (x.style.display = k === 'part' || k === 'sublet' ? '' : 'none'));
      lf.querySelectorAll('.laboronly').forEach((x) => (x.style.display = k === 'labor' ? '' : 'none'));
      document.getElementById('qtylbl').textContent = k === 'labor' ? 'Hours' : 'Qty';
      document.getElementById('pricelbl').textContent = k === 'labor' ? 'Rate' : 'Unit price';
      if (k === 'labor' && !lf.price.value) lf.price.value = dollars(settings.labor_rate_cents);
      lf.taxable.checked = k === 'labor' ? settings.tax_labor === '1' : k === 'part' ? settings.tax_parts === '1' : settings.tax_fees === '1';
    };
    lf.kind.addEventListener('change', () => { lf.price.value = ''; sync(); });
    lf.cost.addEventListener('change', async () => {
      if (lf.kind.value !== 'part' || !lf.cost.value) return;
      const r = await api('/api/part-price?cost_cents=' + toCents(lf.cost.value)); lf.price.value = dollars(r.price_cents);
    });
    sync();
    on('#line', 'submit', async (e) => {
      e.preventDefault(); const b = formData(e.target);
      const body = { job: b.job, kind: b.kind, description: b.description, part_number: b.part_number || '', quantity: Number(b.quantity),
        cost_cents: toCents(b.cost), price_cents: toCents(b.price), taxable: !!b.taxable, tech_id: b.tech_id ? Number(b.tech_id) : null };
      refresh(await api(`/api/ros/${ro.id}/lines`, { method: 'POST', body }));
    });
  }
  on('.toggle', 'click', async (e, el) => {
    const l = ro.lines.find((x) => x.id === Number(el.dataset.id));
    refresh(await api(`/api/ros/${ro.id}/lines/${l.id}`, { method: 'PUT', body: { ...l, approved: !l.approved } }));
  });
  on('.del', 'click', async (e, el) => { if (confirm('Delete this line?')) refresh(await api(`/api/ros/${ro.id}/lines/${el.dataset.id}`, { method: 'DELETE' })); });
  on('#pay', 'submit', async (e) => {
    e.preventDefault(); const b = formData(e.target);
    refresh(await api(`/api/ros/${ro.id}/payments`, { method: 'POST', body: { amount_cents: toCents(b.amount), method: b.method, reference: b.reference } })); toast('Payment recorded');
  });
  on('.delpay', 'click', async (e, el) => { if (confirm('Remove this payment?')) refresh(await api(`/api/ros/${ro.id}/payments/${el.dataset.id}`, { method: 'DELETE' })); });
}


// ---------------- texting ----------------
let msgStatus = null;
async function messagingStatus() { if (!msgStatus) msgStatus = await api('/api/messaging/status'); return msgStatus; }
async function refreshUnread() {
  try {
    const { count } = await api('/api/unread');
    document.querySelectorAll('.unread-badge').forEach((b) => { b.textContent = count; b.hidden = !count; });
  } catch { /* not signed in yet */ }
}
setInterval(() => { if (!location.hash.startsWith('#/login') && document.visibilityState === 'visible') refreshUnread(); }, 30000);

const KIND_LABEL = { estimate: 'Estimate link', ready: 'Ready for pickup', pay: 'Payment link', review: 'Review request', chat: '', system: 'System' };
const bubble = (m) => `<div class="bubble ${m.direction}"><div>${esc(m.body).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')}</div>
  <div class="meta">${esc(fmtDate(m.created_at))}${m.kind && KIND_LABEL[m.kind] ? ' · ' + esc(KIND_LABEL[m.kind]) : ''}${m.ro_number ? ` · <a href="#/ro/${m.ro_id}">RO #${m.ro_number}</a>` : ''}${m.direction === 'out' ? ' · ' + esc(m.status) + (m.error ? ' ' + esc(m.error) : '') : ''}</div></div>`;

async function viewTexts(phoneParam) {
  const [convos, st] = await Promise.all([api('/api/conversations'), messagingStatus()]);
  const phone = phoneParam ? decodeURIComponent(phoneParam) : '';
  const thread = phone ? await api('/api/messages?phone=' + encodeURIComponent(phone)) : null;
  $app.innerHTML = `<div class="toolbar"><h1 style="margin:0">Texts</h1><span class="spacer"></span>
      ${st.sms.live ? `<span class="pill paid">Live texting (${esc(st.sms.name)})</span>` : `<span class="pill waiting_parts">Test mode: texts are not really sent</span>`}</div>
    <div class="texts">
      <div class="panel convos"><form id="newconvo" class="row" style="margin-bottom:8px"><div><input name="phone" placeholder="New text to phone #"></div><div style="flex:0 0 auto"><button class="small">Open</button></div></form>
        ${convos.map((c) => `<a class="convo ${phone && c.phone === phone ? 'on' : ''}" href="#/texts/${encodeURIComponent(c.phone)}">
          <b>${esc(c.customer_id ? custName(c) : c.phone)}</b>${c.unread ? ` <span class="badge">${c.unread}</span>` : ''}${c.opted_out ? ' <span class="pill declined">STOP</span>' : ''}
          <div class="muted">${c.last_direction === 'in' ? '' : 'You: '}${esc((c.last_body || '').slice(0, 60))}</div><div class="muted small">${esc(fmtDate(c.last_at))}</div></a>`).join('') || '<p class="muted">No texts yet.</p>'}
        ${st.sms.live ? '' : `<form id="sim" class="sim"><h2>Test: pretend a customer texted</h2><input name="from" placeholder="Their phone #" value="${esc(phone)}"><input name="body" placeholder="Message (try STOP or HELP)"><button class="small secondary">Simulate reply</button></form>`}
      </div>
      <div class="panel thread">${thread ? `
        <div class="toolbar"><h2 style="margin:0">${thread.customer ? `<a href="#/customers/${thread.customer.id}">${esc(custName(thread.customer))}</a> · ` : ''}${esc(thread.phone)}</h2>
          ${thread.opted_out ? '<span class="pill declined">Replied STOP: can\'t text</span>' : thread.customer && !thread.customer.text_ok ? '<span class="pill waiting_parts">No texting consent on file</span>' : ''}</div>
        <div class="bubbles" id="bubbles">${thread.messages.map(bubble).join('') || '<p class="muted">No messages yet.</p>'}</div>
        <form id="reply" class="reply"><textarea name="body" placeholder="Type a text..." maxlength="1000"></textarea><div><span class="muted small" id="seg"></span><button>Send</button></div></form>`
        : '<p class="muted">Pick a conversation.</p>'}</div>
    </div>`;
  const bb = document.getElementById('bubbles'); if (bb) bb.scrollTop = bb.scrollHeight;
  on('#newconvo', 'submit', (e) => { e.preventDefault(); const p = formData(e.target).phone; if (p) location.hash = '#/texts/' + encodeURIComponent(p.trim()); });
  on('#sim', 'submit', async (e) => { e.preventDefault(); await api('/api/test/inbound', { method: 'POST', body: formData(e.target) }); toast('Simulated text received'); viewTexts(phoneParam); refreshUnread(); });
  const ta = $app.querySelector('#reply textarea');
  if (ta) ta.addEventListener('input', () => { const n = ta.value.length; document.getElementById('seg').textContent = n ? `${n} chars · ${Math.ceil(n / 153) || 1} text${n > 160 ? 's' : ''}` : ''; });
  on('#reply', 'submit', async (e) => { e.preventDefault(); await api('/api/messages', { method: 'POST', body: { phone: thread.phone, body: formData(e.target).body } }); viewTexts(phoneParam); });
  refreshUnread();
}

function textPanel(ro) {
  const paid = ro.status === 'paid', inv = ro.status === 'invoiced';
  return `<div class="panel no-print"><h2>Text the customer</h2>
    ${!ro.phone ? '<p class="muted">No phone number on file.</p>' : !ro.text_ok ? `<p class="muted">This customer hasn't agreed to texts. Ask them, then tick "OK to text" on <a href="#/customers/${ro.customer_id}">their record</a>.</p>` : `
    <div class="toolbar">
      ${['estimate', 'approved'].includes(ro.status) ? '<button class="secondary small tpl" data-k="estimate">Send estimate for approval</button>' : ''}
      ${['ready', 'invoiced'].includes(ro.status) ? '<button class="secondary small tpl" data-k="ready">Ready for pickup</button>' : ''}
      ${inv ? '<button class="secondary small tpl" data-k="pay">Send payment link</button>' : ''}
      ${paid ? `<button class="secondary small tpl" data-k="review">${ro.review_requested_at ? 'Ask for review again' : 'Ask for a review'}</button>` : ''}
      <a class="btn secondary small" href="#/texts/${encodeURIComponent(ro.phone)}">Open conversation</a></div>
    <form id="textro" hidden><input type="hidden" name="kind"><textarea name="body" rows="3"></textarea>
      <div class="toolbar" style="margin-top:6px"><span class="muted small">Edit if you like, then send to ${esc(ro.phone)}.</span><span class="spacer"></span><button type="button" class="secondary small" id="textcancel">Cancel</button><button class="small">Send text</button></div></form>`}
  </div>`;
}
function wireTextPanel(ro, refresh) {
  on('.tpl', 'click', async (e, el) => {
    const p = await api(`/api/ros/${ro.id}/text-preview?kind=${el.dataset.k}`);
    const f = document.getElementById('textro'); f.hidden = false; f.kind.value = el.dataset.k; f.body.value = p.body; f.body.focus();
  });
  on('#textcancel', 'click', () => (document.getElementById('textro').hidden = true));
  on('#textro', 'submit', async (e) => {
    e.preventDefault(); const b = formData(e.target);
    const r = await api(`/api/ros/${ro.id}/text`, { method: 'POST', body: b });
    toast((await messagingStatus()).sms.live ? 'Text sent' : 'Text logged (test mode, not really sent)'); refresh(r);
  });
}

// ---------------- schedule ----------------
async function viewSchedule() {
  const today = new Date(); today.setMinutes(today.getMinutes() - today.getTimezoneOffset());
  const from = today.toISOString().slice(0, 10);
  const to = new Date(today.getTime() + 13 * 864e5).toISOString().slice(0, 10);
  const appts = await api(`/api/appointments?from=${from}&to=${to}`);
  $app.innerHTML = `<h1>Schedule (next 2 weeks)</h1>
    <form id="f" class="panel"><h2>New appointment</h2><div class="row">
      <div><label>Name</label><input name="name" required></div><div><label>Phone</label><input name="phone"></div>
      <div><label>Date & time</label><input type="datetime-local" name="starts_at" required></div>
      <div style="flex:0 0 120px"><label>Minutes</label><input type="number" name="duration_min" value="60"></div></div>
      <div class="row"><div><label>Reason / vehicle</label><input name="reason"></div><div style="flex:0 0 auto"><button>Book</button></div></div></form>
    <div class="panel">${appts.length ? `<table><tr><th>When</th><th>Who</th><th>Reason</th><th></th></tr>
      ${appts.map((a) => `<tr><td>${esc(new Date(a.starts_at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</td>
        <td>${esc(a.first_name ? custName(a) : a.name)} ${esc(a.phone)}</td><td>${esc(a.reason)} ${a.make ? esc(vehName(a)) : ''}</td>
        <td class="num"><button class="small danger del" data-id="${a.id}">Cancel</button></td></tr>`).join('')}</table>` : '<p class="muted">Nothing booked.</p>'}</div>`;
  on('#f', 'submit', async (e) => { e.preventDefault(); await api('/api/appointments', { method: 'POST', body: formData(e.target) }); viewSchedule(); });
  on('.del', 'click', async (e, el) => { if (confirm('Cancel this appointment?')) { await api(`/api/appointments/${el.dataset.id}`, { method: 'DELETE' }); viewSchedule(); } });
}

// ---------------- time clock ----------------
async function viewClock() {
  const [people, ros] = await Promise.all([api('/api/clock'), api('/api/ros?status=approved,in_progress,waiting_parts')]);
  const roOpts = `<option value="">Shop time (no RO)</option>` + ros.map((r) => `<option value="${r.id}">#${r.number} ${esc(vehName(r))} - ${esc(custName(r))}</option>`).join('');
  $app.innerHTML = `<h1>Time clock</h1><div class="panel">${people.length ? `<table><tr><th>Name</th><th>Now on</th><th>Since</th><th></th></tr>
    ${people.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.entry_id ? (p.ro_id ? `<a href="#/ro/${p.ro_id}">RO #${p.ro_number}</a>` : 'Shop time') : '<span class="muted">Off the clock</span>'}</td>
      <td>${p.entry_id ? esc(fmtDate(p.started_at)) : ''}</td>
      <td><div class="row"><select data-emp="${p.id}">${roOpts}</select><button class="small in" data-emp="${p.id}">Clock in</button>
        ${p.entry_id ? `<button class="small danger out" data-emp="${p.id}">Clock out</button>` : ''}</div></td></tr>`).join('')}</table>`
    : '<p class="muted">Add employees in Settings first.</p>'}</div>`;
  on('button.in', 'click', async (e, el) => {
    const sel = $app.querySelector(`select[data-emp="${el.dataset.emp}"]`);
    await api('/api/clock/in', { method: 'POST', body: { employee_id: Number(el.dataset.emp), ro_id: sel.value ? Number(sel.value) : null } }); viewClock();
  });
  on('button.out', 'click', async (e, el) => { await api('/api/clock/out', { method: 'POST', body: { employee_id: Number(el.dataset.emp) } }); viewClock(); });
}

// ---------------- reports ----------------
async function viewReports(fromQ, toQ) {
  const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  const to = toQ || d.toISOString().slice(0, 10);
  const from = fromQ || to.slice(0, 8) + '01';
  const r = await api(`/api/reports/summary?from=${from}&to=${to}&tz=${new Date().getTimezoneOffset()}`);
  const kpi = (k, v) => `<div class="kpi"><div class="v">${v}</div><div class="k">${k}</div></div>`;
  $app.innerHTML = `<div class="toolbar"><h1 style="margin:0">Reports</h1><span class="spacer"></span>
      <form id="f" class="row" style="flex:0 0 auto"><input type="date" name="from" value="${from}"><input type="date" name="to" value="${to}"><button>Run</button></form></div>
    <div class="kpis">${kpi('Sales (invoiced)', money(r.total_cents))}${kpi('Invoiced ROs', r.ro_count)}${kpi('Average RO', money(r.avg_ro_cents))}
      ${kpi('Gross profit', money(r.gross_profit_cents))}${kpi('Labor', money(r.labor_cents))}${kpi('Parts', money(r.parts_cents))}
      ${kpi('Sales tax collected', money(r.tax_cents))}${kpi('Unpaid invoices (all time)', money(r.unpaid_cents))}</div>
    <div class="grid2">
      <div class="panel"><h2>Technicians</h2><table><tr><th>Tech</th><th class="num">Hours billed</th><th class="num">Hours clocked on ROs</th><th class="num">Efficiency</th></tr>
        ${r.techs.map((t) => `<tr><td>${esc(t.name)}</td><td class="num">${Number(t.billed_hours).toFixed(1)}</td><td class="num">${Number(t.clocked_hours).toFixed(1)}</td>
          <td class="num">${t.clocked_hours > 0 ? Math.round((t.billed_hours / t.clocked_hours) * 100) + '%' : '-'}</td></tr>`).join('')}</table></div>
      <div class="panel"><h2>Payments received</h2><table>${r.payments.map((p) => `<tr><td>${esc(p.method)}</td><td class="num">${p.count}</td><td class="num">${money(p.amount_cents)}</td></tr>`).join('') || '<tr><td class="muted">None</td></tr>'}</table>
        <h2 style="margin-top:16px">Open work right now</h2><table>${r.open.map((o) => `<tr><td>${esc(STATUS_LABEL[o.status])}</td><td class="num">${o.count}</td></tr>`).join('') || '<tr><td class="muted">None</td></tr>'}</table></div>
    </div>`;
  on('#f', 'submit', (e) => { e.preventDefault(); const b = formData(e.target); viewReports(b.from, b.to).catch((err) => toast(err.message, true)); });
}

// ---------------- settings ----------------
async function viewSettings() {
  const [s] = await Promise.all([api('/api/settings'), loadEmployees()]);
  const f = (key, label, type = 'text') => `<div><label>${label}</label><input name="${key}" type="${type}" step="0.01" value="${esc(s[key])}"></div>`;
  const cents = (key, label) => `<div><label>${label}</label><input name="${key}" type="number" step="0.01" value="${dollars(s[key])}" data-cents></div>`;
  const chk = (key, label) => `<div><label><input type="checkbox" name="${key}" ${s[key] === '1' ? 'checked' : ''} style="width:auto" data-bool> ${label}</label></div>`;
  $app.innerHTML = `<h1>Settings</h1>
    <form id="shop" class="panel"><h2>Shop and pricing</h2>
      <div class="row">${f('shop_name', 'Shop name')}${f('shop_phone', 'Phone')}${f('shop_address', 'Address')}</div>
      <div class="row">${cents('labor_rate_cents', 'Labor rate ($/hr)')}${cents('diag_rate_cents', 'Diag rate ($/hr)')}${f('parts_markup_pct', 'Flat parts markup %', 'number')}${f('ro_start_number', 'First RO number', 'number')}</div>
      <div class="row">${f('shop_supplies_pct', 'Shop supplies % of labor', 'number')}${cents('shop_supplies_cap_cents', 'Shop supplies cap ($, 0 = none)')}${f('tax_rate_pct', 'Sales tax rate %', 'number')}</div>
      <div class="row">${chk('tax_parts', 'Tax parts')}${chk('tax_labor', 'Tax labor')}${chk('tax_fees', 'Tax fees and shop supplies')}</div>
      <div class="row"><div><label>Parts markup matrix (JSON, optional): [{"max_cost_cents":1000,"markup_pct":150}, ...]</label><textarea name="parts_matrix">${esc(s.parts_matrix)}</textarea></div></div>
      <div class="row"><div><label>Repair info link (e.g. your ProDemand login page, opens from the work list)</label><input name="repair_info_url" value="${esc(s.repair_info_url)}" placeholder="https://"></div></div>
      <div class="row"><div><label>Invoice footer</label><input name="invoice_footer" value="${esc(s.invoice_footer)}"></div></div>
      <p class="muted">Check the tax rate and what is taxable with the shop's accountant. The app applies exactly what is set here.</p>
      <button>Save settings</button></form>
    <form id="textset" class="panel"><h2>Texting and online payments</h2>
      <div id="provstatus" class="muted">Checking...</div>
      <div class="row"><div><label>Google review link (sent in review requests)</label><input name="google_review_url" value="${esc(s.google_review_url)}" placeholder="https://g.page/r/..."></div></div>
      <div class="row"><div><label><input type="checkbox" name="auto_review_request" ${s.auto_review_request === '1' ? 'checked' : ''} style="width:auto" data-bool> Automatically text a review request when a ticket is paid in full</label></div></div>
      <p class="muted small">Templates. Placeholders: {first} {vehicle} {shop} {phone} {balance} {link} {review} {number}</p>
      ${['estimate', 'ready', 'pay', 'review', 'help'].map((k) => `<div class="row"><div><label>${{ estimate: 'Estimate for approval', ready: 'Ready for pickup', pay: 'Payment link', review: 'Review request', help: 'Auto-reply to HELP' }[k]}</label><textarea name="tpl_${k}" rows="2">${esc(s['tpl_' + k])}</textarea></div></div>`).join('')}
      <button>Save texting settings</button></form>
    <div class="panel"><h2>Employees</h2><table>${employees.map((e) => `<tr><td>${esc(e.name)}</td><td>${esc(e.role)}</td><td>${e.active ? '' : '<span class="muted">inactive</span>'}</td>
      <td class="num"><button class="small secondary act" data-id="${e.id}">${e.active ? 'Deactivate' : 'Activate'}</button></td></tr>`).join('')}</table>
      <form id="emp" class="row" style="margin-top:8px"><div><label>Name</label><input name="name" required></div>
        <div><label>Role</label><select name="role"><option value="tech">Tech</option><option value="advisor">Service writer</option><option value="owner">Owner</option></select></div>
        <div style="flex:0 0 auto"><button>Add</button></div></form></div>
    <div class="panel"><h2>Import from Mitchell 1 / ShopKey</h2>
      <p>In Manager SE or ShopKey: Reports → Follow Up → <b>MM – Create Data Export File</b>, widest date range, Search, then Print. It saves <code>Followup.csv</code> (default folder <code>C:\\ProgramData\\M1-SK\\MailMerge</code>). Choose that file here. Running it again later only adds new customers and vehicles and updates mileage.</p>
      <div class="row"><div><input type="file" id="csv" accept=".csv,text/csv"></div>
        <div style="flex:0 0 auto"><button id="preview" class="secondary">Preview</button> <button id="doimport">Import</button></div></div>
      <pre id="importResult" class="muted" style="white-space:pre-wrap"></pre></div>
    <p><button class="secondary" id="logout">Sign out</button></p>`;
  on('#shop', 'submit', async (e) => {
    e.preventDefault(); const form = e.target; const body = {};
    for (const el of form.elements) {
      if (!el.name) continue;
      if (el.dataset.bool !== undefined) body[el.name] = el.checked ? '1' : '0';
      else if (el.dataset.cents !== undefined) body[el.name] = String(toCents(el.value));
      else body[el.name] = el.value;
    }
    try { JSON.parse(body.parts_matrix || '[]'); } catch { throw new Error('The parts matrix is not valid JSON'); }
    await api('/api/settings', { method: 'PUT', body }); toast('Settings saved');
  });
  messagingStatus().then((st) => {
    const line = (label, p, setup) => `<p><b>${label}:</b> ${p.error ? `<span style="color:var(--bad)">${esc(p.error)}</span>` : p.live ? `live (${esc(p.name)})` : `test mode, nothing is really sent or charged. ${setup}`}</p>`;
    document.getElementById('provstatus').innerHTML = line('Texting', st.sms, 'Add the Twilio keys to go live.') + line('Card payments', st.pay, 'Add the Stripe keys to go live.') +
      `<details><summary>Webhook addresses for the provider dashboards</summary><p class="small">Twilio incoming messages: <code>${esc(st.webhooks.sms)}</code><br>Twilio status callback: <code>${esc(st.webhooks.sms_status)}</code><br>Stripe events (checkout.session.completed): <code>${esc(st.webhooks.pay)}</code></p></details>`;
  }).catch((err) => (document.getElementById('provstatus').textContent = err.message));
  on('#textset', 'submit', async (e) => {
    e.preventDefault(); const body = {};
    for (const el of e.target.elements) { if (!el.name) continue; body[el.name] = el.dataset.bool !== undefined ? (el.checked ? '1' : '0') : el.value; }
    await api('/api/settings', { method: 'PUT', body }); toast('Texting settings saved');
  });
  on('#emp', 'submit', async (e) => { e.preventDefault(); await api('/api/employees', { method: 'POST', body: formData(e.target) }); viewSettings(); });
  on('.act', 'click', async (e, el) => { const x = employees.find((y) => y.id === Number(el.dataset.id)); await api(`/api/employees/${x.id}`, { method: 'PUT', body: { ...x, active: !x.active } }); viewSettings(); });
  const doImport = async (dry) => {
    const file = document.getElementById('csv').files[0]; if (!file) throw new Error('Choose the Followup.csv file first');
    const r = await api('/api/import/followup' + (dry ? '?dry=1' : ''), { method: 'POST', body: await file.text() });
    document.getElementById('importResult').textContent =
      `${dry ? 'PREVIEW (nothing saved)' : 'IMPORTED'}\nRows: ${r.rows}\nNew customers: ${r.new_customers}\nNew vehicles: ${r.new_vehicles}\nMileage updated: ${r.updated_mileage}\nSkipped (no name): ${r.skipped_no_name}\n` +
      `Columns used: ${Object.entries(r.mapped_columns).map(([k, v]) => `${v} → ${k}`).join(', ')}\nColumns ignored: ${r.ignored_columns.join(', ') || 'none'}`;
  };
  on('#preview', 'click', () => doImport(true));
  on('#doimport', 'click', () => doImport(false));
  on('#logout', 'click', async () => { await api('/api/logout', { method: 'POST' }); location.hash = '#/login'; });
}

route();
