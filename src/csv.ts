// CSV parsing and mapping for Mitchell 1 Manager SE / ShopKey "Followup.csv" exports.
// Mitchell does not publish the column list, so headers are matched by alias and
// anything unrecognized is reported back instead of silently dropped.

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

export type Target =
  | 'first_name' | 'last_name' | 'full_name' | 'company' | 'phone' | 'phone2' | 'email'
  | 'address' | 'city' | 'state' | 'zip'
  | 'vin' | 'year' | 'make' | 'model' | 'engine' | 'plate' | 'mileage' | 'last_service';

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

const ALIASES: Record<Target, string[]> = {
  first_name: ['firstname', 'first', 'fname', 'customerfirstname'],
  last_name: ['lastname', 'last', 'lname', 'customerlastname', 'surname'],
  full_name: ['name', 'customer', 'customername', 'fullname'],
  company: ['company', 'companyname', 'business', 'fleet'],
  phone: ['phone', 'homephone', 'phone1', 'primaryphone', 'cellphone', 'cell', 'mobile', 'mobilephone', 'telephone'],
  phone2: ['workphone', 'phone2', 'businessphone', 'otherphone', 'altphone'],
  email: ['email', 'emailaddress', 'email1'],
  address: ['address', 'address1', 'street', 'streetaddress', 'addr1'],
  city: ['city', 'town'],
  state: ['state', 'st', 'province'],
  zip: ['zip', 'zipcode', 'postalcode', 'postal'],
  vin: ['vin', 'vinnumber', 'vehicleidentificationnumber', 'serial'],
  year: ['year', 'yr', 'vehicleyear', 'modelyear'],
  make: ['make', 'vehiclemake', 'mfr'],
  model: ['model', 'vehiclemodel'],
  engine: ['engine', 'enginesize', 'motor'],
  plate: ['license', 'licenseplate', 'plate', 'tag', 'licenseno', 'licensenumber', 'lic'],
  mileage: ['mileage', 'odometer', 'miles', 'lastmileage', 'mileagein'],
  last_service: ['lastservice', 'lastservicedate', 'servicedate', 'lastvisit', 'lastdate', 'date'],
};

export interface Mapping {
  columns: Partial<Record<Target, number>>;
  unmapped: string[];
}

export function mapHeaders(headers: string[]): Mapping {
  const columns: Partial<Record<Target, number>> = {};
  const unmapped: string[] = [];
  headers.forEach((h, i) => {
    const n = norm(h);
    const hit = (Object.keys(ALIASES) as Target[]).find((t) => columns[t] === undefined && ALIASES[t].includes(n));
    if (hit) columns[hit] = i;
    else unmapped.push(h);
  });
  return { columns, unmapped };
}

export interface ImportRecord {
  first_name: string;
  last_name: string;
  company: string;
  phone: string;
  email: string;
  address: string;
  vin: string;
  year: number | null;
  make: string;
  model: string;
  engine: string;
  plate: string;
  mileage: number | null;
}

export const digits = (s: string) => s.replace(/\D/g, '');

export function toRecords(rows: string[][], m: Mapping): ImportRecord[] {
  const get = (r: string[], t: Target) => (m.columns[t] !== undefined ? (r[m.columns[t]!] ?? '').trim() : '');
  return rows.map((r) => {
    let first = get(r, 'first_name');
    let last = get(r, 'last_name');
    const full = get(r, 'full_name');
    if (!first && !last && full) {
      // Handle "Last, First" and "First Last"
      if (full.includes(',')) { [last, first] = full.split(',', 2).map((x) => x.trim()); }
      else { const parts = full.split(/\s+/); last = parts.pop() ?? ''; first = parts.join(' '); }
    }
    const street = get(r, 'address');
    const cityLine = [get(r, 'city'), [get(r, 'state'), get(r, 'zip')].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    const yearNum = parseInt(get(r, 'year'), 10);
    const miles = parseInt(digits(get(r, 'mileage')), 10);
    return {
      first_name: first,
      last_name: last,
      company: get(r, 'company'),
      phone: get(r, 'phone') || get(r, 'phone2'),
      email: get(r, 'email'),
      address: [street, cityLine].filter(Boolean).join(', '),
      vin: get(r, 'vin').toUpperCase().replace(/[^A-Z0-9]/g, ''),
      year: Number.isFinite(yearNum) && yearNum > 1900 && yearNum < 2100 ? yearNum : null,
      make: get(r, 'make'),
      model: get(r, 'model'),
      engine: get(r, 'engine'),
      plate: get(r, 'plate').toUpperCase(),
      mileage: Number.isFinite(miles) ? miles : null,
    };
  });
}

/** Key used to decide whether two rows are the same customer. */
export function customerKey(r: Pick<ImportRecord, 'first_name' | 'last_name' | 'company' | 'phone'>): string {
  const name = `${r.first_name} ${r.last_name} ${r.company}`.toLowerCase().replace(/\s+/g, ' ').trim();
  const ph = digits(r.phone).slice(-10);
  return ph ? `${ph}|${name}` : `|${name}`;
}
