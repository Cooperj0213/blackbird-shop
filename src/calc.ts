// Pure money math. All amounts are integer cents. No I/O here so it can be unit tested.

export type LineKind = 'labor' | 'part' | 'fee' | 'sublet';

export interface Line {
  kind: LineKind;
  quantity: number;
  price_cents: number;
  cost_cents?: number;
  taxable: number | boolean;
  approved: number | boolean;
}

export interface Settings {
  shop_supplies_pct: number;
  shop_supplies_cap_cents: number;
  tax_rate_pct: number;
  tax_parts: boolean;
  tax_labor: boolean;
  tax_fees: boolean;
}

export interface Totals {
  labor_cents: number;
  parts_cents: number;
  fees_cents: number;
  supplies_cents: number;
  tax_cents: number;
  total_cents: number;
  cost_cents: number;
  gross_profit_cents: number;
}

export interface MatrixRow {
  max_cost_cents: number; // applies when unit cost <= this
  markup_pct: number;
}

export const lineAmount = (l: Pick<Line, 'quantity' | 'price_cents'>): number =>
  Math.round(Number(l.quantity) * Number(l.price_cents));

const truthy = (v: number | boolean | undefined) => v === true || v === 1;

export function computeTotals(lines: Line[], s: Settings): Totals {
  let labor = 0, parts = 0, fees = 0, cost = 0, taxBase = 0;
  for (const l of lines) {
    if (!truthy(l.approved)) continue;
    const amt = lineAmount(l);
    cost += Math.round(Number(l.quantity) * Number(l.cost_cents ?? 0));
    let taxedKind = false;
    if (l.kind === 'labor') { labor += amt; taxedKind = s.tax_labor; }
    else if (l.kind === 'part') { parts += amt; taxedKind = s.tax_parts; }
    else { fees += amt; taxedKind = s.tax_fees; }
    if (taxedKind && truthy(l.taxable)) taxBase += amt;
  }
  let supplies = Math.round((labor * s.shop_supplies_pct) / 100);
  if (s.shop_supplies_cap_cents > 0) supplies = Math.min(supplies, s.shop_supplies_cap_cents);
  if (s.tax_fees) taxBase += supplies;
  const tax = Math.round((taxBase * s.tax_rate_pct) / 100);
  const total = labor + parts + fees + supplies + tax;
  return {
    labor_cents: labor,
    parts_cents: parts,
    fees_cents: fees,
    supplies_cents: supplies,
    tax_cents: tax,
    total_cents: total,
    cost_cents: cost,
    gross_profit_cents: labor + parts + fees + supplies - cost,
  };
}

/** Suggested unit sell price for a part from its unit cost. Matrix rows are checked in ascending max_cost order. */
export function suggestPartPrice(costCents: number, matrix: MatrixRow[], flatMarkupPct: number): number {
  const rows = [...matrix].sort((a, b) => a.max_cost_cents - b.max_cost_cents);
  const row = rows.find((r) => costCents <= r.max_cost_cents);
  const pct = row ? row.markup_pct : flatMarkupPct;
  return Math.round(costCents * (1 + pct / 100));
}

/** Parse "$1,234.56" or "1234.56" into cents. Returns null for blanks/garbage. */
export function toCents(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  const s = String(v).replace(/[$,\s]/g, '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}
