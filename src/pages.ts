// Customer-facing pages (opened from a text on the customer's phone). Server-rendered, no login, mobile first.
import type { Settings, Line, Totals } from './calc';

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
const money = (c: number) => '$' + (Number(c || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function shell(s: Record<string, string>, title: string, body: string) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(s.shop_name)}</title><link rel="icon" href="/emblem.png">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Roboto:wght@300;400;500;700&display=swap">
<style>
:root{--accent:#8b0000;--ink:#1b1b1b;--muted:#5e5e5e;--line:#e2e2e2}
*{box-sizing:border-box}body{margin:0;font-family:Roboto,Arial,sans-serif;color:var(--ink);background:#f1f1f1}
header{background:#000;color:#fff;padding:12px 16px;display:flex;align-items:center;gap:10px;border-bottom:3px solid var(--accent)}
header img{height:40px}header b{letter-spacing:.15em;text-transform:uppercase;font-weight:300}header b strong{font-weight:700}
main{max-width:640px;margin:0 auto;padding:16px}
.card{background:#fff;border:1px solid var(--line);border-radius:4px;padding:16px;margin-bottom:14px}
h1{font-weight:300;letter-spacing:.06em;text-transform:uppercase;font-size:1.35rem;margin:0 0 6px}
h2{font-size:.9rem;letter-spacing:.1em;text-transform:uppercase;margin:0 0 10px;font-weight:500}
.muted{color:var(--muted)}table{width:100%;border-collapse:collapse}td{padding:6px 0;vertical-align:top}td.n{text-align:right;white-space:nowrap}
.job{border-top:1px solid var(--line);padding:12px 0}.job:first-child{border-top:0}
.job label{display:flex;gap:10px;align-items:flex-start;font-weight:500;font-size:1.05rem}
.job input[type=checkbox]{width:24px;height:24px;accent-color:var(--accent);flex:none;margin-top:1px}
.job .lines{margin:6px 0 0 34px;font-size:.9rem;color:var(--muted)}
.tot td{padding:3px 0}.tot .grand td{font-weight:700;font-size:1.15rem;border-top:2px solid var(--ink);padding-top:8px}
input[type=text]{width:100%;padding:12px;font-size:1rem;border:1px solid #bbb;border-radius:4px}
button{width:100%;padding:14px;font-size:1rem;letter-spacing:.08em;text-transform:uppercase;font-weight:500;color:#fff;background:var(--accent);border:0;border-radius:3px;cursor:pointer}
button.secondary{background:#fff;color:var(--accent);border:1px solid var(--accent)}
.ok{background:#e8f3ea;border-color:#b9dcc0}.warn{background:#fff6e0;border-color:#f0d9a0}
.fine{font-size:.78rem;color:var(--muted);margin-top:10px}
</style></head><body><header><img src="/emblem.png" alt=""><b><strong>${esc((s.shop_name || '').split(' ')[0])}</strong> ${esc((s.shop_name || '').split(' ').slice(1).join(' '))}</b></header>
<main>${body}</main></body></html>`;
}

export function messagePage(s: Record<string, string>, title: string, text: string) {
  return shell(s, title, `<div class="card"><h1>${esc(title)}</h1><p>${esc(text)}</p>${s.shop_phone ? `<p><a href="tel:${esc(s.shop_phone)}">Call ${esc(s.shop_phone)}</a></p>` : ''}</div>`);
}

const vehicle = (ro: any) => [ro.year, ro.make, ro.model].filter(Boolean).join(' ');

export function estimatePage(s: Record<string, string>, ro: any, approval: any, computeTotals: (l: Line[], s: Settings) => Totals, cs: Settings) {
  const groups = new Map<string, any[]>();
  for (const l of ro.lines) { const k = l.job || `line-${l.id}`; if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(l); }
  const canApprove = ro.status === 'estimate' || ro.status === 'approved';
  const jobsHtml = [...groups.entries()].map(([k, lines]) => {
    const all = computeTotals(lines.map((l: any) => ({ ...l, approved: 1 })), { ...cs, shop_supplies_pct: 0, tax_rate_pct: 0 });
    const title = k.startsWith('line-') ? lines[0].description : k;
    const checked = lines.some((l: any) => l.approved);
    return `<div class="job"><label><input type="checkbox" name="job" value="${esc(k)}" ${checked ? 'checked' : ''} ${canApprove ? '' : 'disabled'}>
      <span style="flex:1">${esc(title)}</span><span>${money(all.total_cents)}</span></label>
      <div class="lines">${lines.map((l: any) => `${esc(l.kind === 'labor' ? 'Labor' : l.kind === 'part' ? 'Part' : 'Fee')}: ${esc(l.description)}${l.kind === 'part' && l.quantity !== 1 ? ` × ${esc(l.quantity)}` : ''}`).join('<br>')}</div></div>`;
  }).join('');
  const t = ro.totals;
  return shell(s, `Estimate #${ro.number}`, `
  <div class="card"><h1>Estimate #${esc(ro.number)}</h1>
    <div class="muted">${esc(vehicle(ro))}${ro.plate ? ' · ' + esc(ro.plate) : ''}</div>
    ${ro.concern ? `<p><b>You told us:</b> ${esc(ro.concern)}</p>` : ''}${ro.cause ? `<p><b>We found:</b> ${esc(ro.cause)}</p>` : ''}</div>
  ${approval ? `<div class="card ok">Approved by ${esc(approval.name)} on ${esc(new Date(approval.created_at.replace(' ', 'T') + 'Z').toLocaleString('en-US'))} for ${money(approval.total_cents)}.${canApprove ? ' You can change your choices below.' : ''}</div>` : ''}
  <form method="post" class="card"><h2>Recommended work</h2>
    <p class="muted" style="margin-top:0">Tick the work you want us to do.</p>
    ${jobsHtml}
    <table class="tot" style="margin-top:10px">
      <tr><td>Currently selected, before tax</td><td class="n">${money(t.labor_cents + t.parts_cents + t.fees_cents + t.supplies_cents)}</td></tr>
      <tr><td>Tax</td><td class="n">${money(t.tax_cents)}</td></tr>
      <tr class="grand"><td>Total</td><td class="n">${money(t.total_cents)}</td></tr></table>
    <p class="fine">The total updates after you approve. Prices are good for 30 days. Additional work will not be done without your OK.</p>
    ${canApprove ? `<p><input type="text" name="name" placeholder="Type your full name to approve" autocomplete="name" required></p>
    <button>Approve selected work</button>` : `<p class="muted">Work on this order has started. Call the shop to make changes.</p>`}
  </form>
  ${s.shop_phone ? `<p class="muted" style="text-align:center">Questions? Reply to the text or call <a href="tel:${esc(s.shop_phone)}">${esc(s.shop_phone)}</a></p>` : ''}`);
}

export function payPage(s: Record<string, string>, ro: any, status: string) {
  const paid = ro.balance_cents <= 0;
  const note = status === 'done' || paid ? `<div class="card ok"><b>Payment received.</b> Thank you! A receipt is on its way from our card processor.</div>`
    : status === 'cancelled' ? `<div class="card warn">Payment was cancelled. You can try again below.</div>` : '';
  return shell(s, `Invoice #${ro.number}`, `${note}
  <div class="card"><h1>Invoice #${esc(ro.number)}</h1><div class="muted">${esc(vehicle(ro))}</div>
    <table class="tot" style="margin-top:12px">
      <tr><td>Labor</td><td class="n">${money(ro.totals.labor_cents)}</td></tr>
      <tr><td>Parts</td><td class="n">${money(ro.totals.parts_cents)}</td></tr>
      ${ro.totals.fees_cents + ro.totals.supplies_cents ? `<tr><td>Fees and shop supplies</td><td class="n">${money(ro.totals.fees_cents + ro.totals.supplies_cents)}</td></tr>` : ''}
      <tr><td>Tax</td><td class="n">${money(ro.totals.tax_cents)}</td></tr>
      <tr><td>Total</td><td class="n">${money(ro.totals.total_cents)}</td></tr>
      ${ro.paid_cents ? `<tr><td>Paid</td><td class="n">−${money(ro.paid_cents)}</td></tr>` : ''}
      <tr class="grand"><td>Balance due</td><td class="n">${money(Math.max(0, ro.balance_cents))}</td></tr></table>
  </div>
  ${paid ? '' : `<form method="post"><button>Pay ${money(ro.balance_cents)} by card</button></form><p class="fine" style="text-align:center">You'll be taken to a secure checkout page.</p>`}`);
}

export function testPayPage(s: Record<string, string>, sess: any, back: string, cancel: string) {
  return shell(s, 'Test checkout', `<div class="card warn"><h1>Test checkout</h1>
    <p>Card payments aren't connected yet, so this page stands in for the real checkout. No money moves.</p>
    <p style="font-size:1.3rem"><b>${money(sess.amount_cents)}</b></p>
    ${sess.status === 'paid' ? '<p><b>Already paid.</b></p>' : `<form method="post"><input type="hidden" name="back" value="${esc(back)}"><button>Simulate successful payment</button></form>`}
    <p><a href="${esc(cancel)}">Cancel</a></p></div>`);
}
