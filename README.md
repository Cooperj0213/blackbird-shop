# Blackbird Shop

Shop management system for Blackbird Motor Works: customers, vehicles (free VIN decode from NHTSA), estimates and repair orders, labor/parts/fees with a parts markup matrix, shop supplies and sales tax, invoices and payments, job board, tech time clock, schedule, reports, and an importer for Mitchell 1 Manager SE / ShopKey `Followup.csv` exports.

Runs on Cloudflare Workers with a D1 (SQLite) database. Money is stored in cents.

## What it does not do yet

- Labor times and repair procedures are typed in by hand. They come from licensed data (ProDemand, ALLDATA, MOTOR) and need a separate agreement.
- No live parts ordering (PartsTech integration is planned).
- No customer texting, card terminal, or QuickBooks export yet.
- Repair-order history from Manager SE is not imported yet. That needs a copy of its Database Backup file to inspect.

## Run it locally

```
npm install
cp .dev.vars.example .dev.vars    # set APP_PASSWORD and SESSION_SECRET
npm run db:migrate:local
npm run dev                        # http://localhost:8787
npm test
```

## Deploy to Cloudflare

```
npx wrangler login
npx wrangler d1 create blackbird-shop     # paste the database_id into wrangler.jsonc
npm run db:migrate
npx wrangler secret put APP_PASSWORD
npx wrangler secret put SESSION_SECRET    # any long random string
npm run deploy
```

Put Cloudflare Access in front of the site for per-person logins if the shared password isn't enough.

## Importing from Mitchell 1 / ShopKey

In Manager SE or ShopKey: Reports → Follow Up → **MM – Create Data Export File**, choose the widest date range, Search, then Print. It writes `Followup.csv` (default `C:\ProgramData\M1-SK\MailMerge`). In this app: Settings → Import → Preview, then Import. Re-running it during the parallel run only adds new customers/vehicles and raises mileage; it does not create duplicates.

## First-time setup

Settings: labor rate, parts markup or matrix, shop supplies, sales tax rate and what is taxable (confirm with the shop's accountant), first RO number (set it above Mitchell's last RO number to avoid overlap), employees.
