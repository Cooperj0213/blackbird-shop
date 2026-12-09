// Swappable texting and payment providers.
// The app only talks to the SmsProvider / PayProvider interfaces, so Twilio or Stripe
// can be replaced (Telnyx, Square, ...) by adding one class here.
// With no keys configured, the "test" providers are used: nothing leaves the app,
// messages are marked simulated and payments go through a built-in test page.

export interface ProviderEnv {
  SMS_PROVIDER?: string;      // 'twilio' | 'test' (default: twilio if its keys exist, else test)
  PAY_PROVIDER?: string;      // 'stripe' | 'test' (default: stripe if its key exists, else test)
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_FROM?: string;       // +1XXXXXXXXXX, or a Messaging Service SID starting with MG
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
}

// ---------- shared crypto helpers ----------
const enc = new TextEncoder();
async function hmac(alg: 'SHA-1' | 'SHA-256', key: string, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: alg }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const hex = (u: Uint8Array) => [...u].map((b) => b.toString(16).padStart(2, '0')).join('');
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
export function randomToken(bytes = 18): string {
  const u = crypto.getRandomValues(new Uint8Array(bytes));
  return b64(u).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** US-centric phone normalization to E.164. Returns '' if it can't be a valid number. */
export function toE164(raw: string): string {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d.startsWith('1')) return '+' + d;
  if (String(raw).trim().startsWith('+') && d.length >= 8 && d.length <= 15) return '+' + d;
  return '';
}

// ---------- SMS ----------
export interface SendResult { provider: string; id: string; status: string; error?: string }
export interface InboundSms { from: string; to: string; body: string; id: string }
export interface StatusUpdate { id: string; status: string; error?: string }

export interface SmsProvider {
  name: string;
  live: boolean;
  send(to: string, body: string, statusCallbackUrl?: string): Promise<SendResult>;
  /** Validate and parse an inbound webhook. Returns null if the request is not genuine. */
  parseInbound(req: Request, publicUrl: string): Promise<InboundSms | null>;
  parseStatus(req: Request, publicUrl: string): Promise<StatusUpdate | null>;
  /** Body to answer the inbound webhook with. */
  inboundReply(): Response;
}

export class TestSms implements SmsProvider {
  name = 'test';
  live = false;
  async send(): Promise<SendResult> {
    return { provider: this.name, id: 'test_' + randomToken(9), status: 'simulated' };
  }
  async parseInbound(req: Request): Promise<InboundSms | null> {
    // Test mode: staff can simulate a customer reply from the app (route is behind login).
    const b = await req.json<{ from: string; body: string }>();
    return { from: toE164(b.from), to: '', body: String(b.body || ''), id: 'test_' + randomToken(9) };
  }
  async parseStatus(): Promise<StatusUpdate | null> { return null; }
  inboundReply() { return new Response('ok'); }
}

export class TwilioSms implements SmsProvider {
  name = 'twilio';
  live = true;
  private sid: string; private token: string; private from: string;
  constructor(sid: string, token: string, from: string) { this.sid = sid; this.token = token; this.from = from; }

  async send(to: string, body: string, statusCallbackUrl?: string): Promise<SendResult> {
    const form = new URLSearchParams({ To: to, Body: body });
    if (this.from.startsWith('MG')) form.set('MessagingServiceSid', this.from);
    else form.set('From', this.from);
    if (statusCallbackUrl) form.set('StatusCallback', statusCallbackUrl);
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${this.sid}/Messages.json`, {
      method: 'POST',
      headers: { authorization: 'Basic ' + btoa(`${this.sid}:${this.token}`), 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    const data = await res.json<any>().catch(() => ({}));
    if (!res.ok) return { provider: this.name, id: '', status: 'failed', error: data.message || `Twilio error ${res.status}` };
    return { provider: this.name, id: data.sid, status: data.status || 'queued' };
  }

  /** Twilio signature: base64(HMAC-SHA1(authToken, url + sorted(key+value)...)). */
  static async signature(token: string, url: string, params: Record<string, string>): Promise<string> {
    const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
    return b64(await hmac('SHA-1', token, data));
  }
  private async verifiedForm(req: Request, publicUrl: string): Promise<Record<string, string> | null> {
    const sig = req.headers.get('x-twilio-signature') || '';
    const params = Object.fromEntries(new URLSearchParams(await req.text()));
    const expected = await TwilioSms.signature(this.token, publicUrl, params);
    return sig && safeEqual(sig, expected) ? params : null;
  }
  async parseInbound(req: Request, publicUrl: string): Promise<InboundSms | null> {
    const p = await this.verifiedForm(req, publicUrl);
    if (!p) return null;
    return { from: toE164(p.From || ''), to: p.To || '', body: p.Body || '', id: p.MessageSid || p.SmsSid || '' };
  }
  async parseStatus(req: Request, publicUrl: string): Promise<StatusUpdate | null> {
    const p = await this.verifiedForm(req, publicUrl);
    if (!p) return null;
    return { id: p.MessageSid || '', status: p.MessageStatus || '', error: p.ErrorCode ? `Error ${p.ErrorCode}` : undefined };
  }
  inboundReply() {
    // Empty TwiML: we reply from the app, not automatically.
    return new Response('<?xml version="1.0" encoding="UTF-8"?><Response></Response>', { headers: { 'content-type': 'text/xml' } });
  }
}

export function smsProvider(env: ProviderEnv): SmsProvider {
  const want = env.SMS_PROVIDER || (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM ? 'twilio' : 'test');
  if (want === 'twilio') {
    if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_FROM) throw new Error('Twilio is selected but its keys are not set');
    return new TwilioSms(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN, env.TWILIO_FROM);
  }
  return new TestSms();
}

// ---------- Payments ----------
export interface CheckoutInput { roId: number; roNumber: number; amountCents: number; description: string; successUrl: string; cancelUrl: string; email?: string }
export interface Checkout { provider: string; ref: string; url: string }
export interface PaidEvent { ref: string; roId: number; amountCents: number; eventId: string }

export interface PayProvider {
  name: string;
  live: boolean;
  createCheckout(i: CheckoutInput): Promise<Checkout>;
  /** Validate and parse a webhook. Returns null for genuine events we don't act on; throws on a bad signature. */
  parseWebhook(req: Request): Promise<PaidEvent | null>;
}

export class TestPay implements PayProvider {
  name = 'test';
  live = false;
  async createCheckout(i: CheckoutInput): Promise<Checkout> {
    const ref = 'test_' + randomToken(9);
    // The built-in test page lives at /pay/test/<ref>?back=<successUrl>
    return { provider: this.name, ref, url: `/pay/test/${ref}?back=${encodeURIComponent(i.successUrl)}&cancel=${encodeURIComponent(i.cancelUrl)}` };
  }
  async parseWebhook(): Promise<PaidEvent | null> { return null; }
}

export class StripePay implements PayProvider {
  name = 'stripe';
  live = true;
  private key: string; private webhookSecret: string;
  constructor(key: string, webhookSecret: string) { this.key = key; this.webhookSecret = webhookSecret; }

  async createCheckout(i: CheckoutInput): Promise<Checkout> {
    const f = new URLSearchParams({
      mode: 'payment',
      success_url: i.successUrl,
      cancel_url: i.cancelUrl,
      client_reference_id: String(i.roId),
      'metadata[ro_id]': String(i.roId),
      'payment_intent_data[metadata][ro_id]': String(i.roId),
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': String(i.amountCents),
      'line_items[0][price_data][product_data][name]': i.description,
    });
    if (i.email) f.set('customer_email', i.email);
    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: f,
    });
    const data = await res.json<any>();
    if (!res.ok) throw new Error(data.error?.message || `Stripe error ${res.status}`);
    return { provider: this.name, ref: data.id, url: data.url };
  }

  /** Stripe signature: header t=<ts>,v1=<hex hmac-sha256 of "<ts>.<raw body>">; 5 minute tolerance. */
  static async verify(rawBody: string, header: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
    const parts = header.split(',').map((p) => p.split('=', 2) as [string, string]);
    const t = parts.find(([k]) => k === 't')?.[1];
    const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
    if (!t || !sigs.length) return false;
    if (Math.abs(nowSec - Number(t)) > 300) return false;
    const expected = hex(await hmac('SHA-256', secret, `${t}.${rawBody}`));
    return sigs.some((s) => safeEqual(s, expected));
  }

  async parseWebhook(req: Request): Promise<PaidEvent | null> {
    const raw = await req.text();
    if (!this.webhookSecret || !(await StripePay.verify(raw, req.headers.get('stripe-signature') || '', this.webhookSecret)))
      throw new Error('Bad Stripe signature');
    const evt = JSON.parse(raw);
    if (evt.type !== 'checkout.session.completed' && evt.type !== 'checkout.session.async_payment_succeeded') return null;
    const s = evt.data?.object ?? {};
    if (s.payment_status !== 'paid') return null;
    return { ref: s.id, roId: Number(s.metadata?.ro_id || s.client_reference_id), amountCents: Number(s.amount_total), eventId: evt.id };
  }
}

export function payProvider(env: ProviderEnv): PayProvider {
  const want = env.PAY_PROVIDER || (env.STRIPE_SECRET_KEY ? 'stripe' : 'test');
  if (want === 'stripe') {
    if (!env.STRIPE_SECRET_KEY) throw new Error('Stripe is selected but STRIPE_SECRET_KEY is not set');
    return new StripePay(env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET || '');
  }
  return new TestPay();
}

/** Fill {placeholders} in a message template. Unknown placeholders are left out. */
export function fillTemplate(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '').replace(/\s+/g, ' ').trim();
}
