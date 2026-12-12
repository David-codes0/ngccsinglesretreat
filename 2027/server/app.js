import express from 'express';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { closesAt, fee, installments } from '../public/event.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const minutes = 60_000;
const sessionAge = 7 * 24 * 60 * minutes;
const emailAddress = value => String(value ?? '').trim().toLowerCase();
const validEmail = email => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const paymentRef = /^well2027-[a-f0-9]{32}$/;
const active = status => ['created', 'pending'].includes(status);
const error = (status, message) => Object.assign(new Error(message), { status });
const equality = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function dataFor(body, email, now) {
  const name = String(body.name ?? '').trim();
  const whatsapp = String(body.whatsapp ?? '').trim().replace(/[\s().-]/g, '');
  const { sex, relationship, membership } = body;
  if (name.length < 2 || name.length > 100) throw error(400, 'Enter your full name.');
  if (!/^\+?[0-9]{7,15}$/.test(whatsapp)) throw error(400, 'Enter a valid WhatsApp number, including the country code if needed.');
  if (!['Male', 'Female'].includes(sex) || !['Yes', 'No'].includes(relationship) ||
      !['Yes (NGCC Eruwa)', 'Yes (NGCC Ibadan)', 'No'].includes(membership)) {
    throw error(400, 'Choose an answer for each registration question.');
  }
  return { email, name, sex, relationship, whatsapp, membership, registeredAt: new Date(now).toISOString() };
}

function totals(records) {
  const success = records.filter(record => record.status === 'success');
  const paid = success.reduce((sum, record) => sum + Number(record.amountKobo), 0);
  const current = records.findLast(record => active(record.status));
  return { paid, balance: Math.max(fee - paid, 0), current, mode: success[0]?.mode || current?.mode || null, count: success.length };
}

export function createApp({ store, gateway, secret, origin, whatsapp, demo = false, trustProxy = 0, clock = Date.now }) {
  const app = express();
  const cookie = 'well_session';
  const limits = new Map();
  const available = Boolean(store && secret);
  const paymentEnabled = Boolean(gateway && whatsapp);
  // Sheets makes no uniqueness guarantees. Keep reads/updates that choose a row
  // or payment amount in one queue; deploy one application process.
  let queue = Promise.resolve();
  function serial(fn) {
    const task = queue.then(fn);
    queue = task.catch(() => {});
    return task;
  }
  const mac = value => createHmac('sha256', secret).update(value).digest('hex');
  const cookieOptions = { httpOnly: true, secure: origin?.startsWith('https:'), sameSite: 'lax', path: '/' };
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', trustProxy);
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    if (cookieOptions.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  function setSession(res, email) {
    const raw = Buffer.from(JSON.stringify({ email, expires: clock() + sessionAge })).toString('base64url');
    res.cookie(cookie, `${raw}.${mac(raw)}`, { ...cookieOptions, maxAge: sessionAge });
  }
  function session(req) {
    const token = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${cookie}=`))?.slice(cookie.length + 1);
    if (!token || !secret || !/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(token)) return null;
    const [raw, signature] = token.split('.');
    if (!equality(signature, mac(raw))) return null;
    try {
      const { email, expires } = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
      return expires > clock() && validEmail(email) ? email : null;
    } catch { return null; }
  }
  function auth(req) {
    const email = session(req);
    if (!email || !store) throw error(401, 'Sign in with your email to continue.');
    return email;
  }
  function limit(key, ceiling, window) {
    const now = clock();
    const bucket = limits.get(key);
    if (!bucket || bucket.expires <= now) { limits.set(key, { count: 1, expires: now + window }); return; }
    if (bucket.count++ >= ceiling) throw error(429, 'Too many attempts. Please wait a few minutes before trying again.');
  }
  // Keep the rate-limit table bounded as new requests arrive.
  function prune() {
    const now = clock();
    for (const [key, value] of limits) if (value.expires <= now) limits.delete(key);
  }

  async function reconcile(record) {
    const details = await gateway.verify(record.reference);
    if (!details) return { record, provider: null };
    const { status, reference, amount, currency } = details;
    if (status === 'success' || status === 'reversed') {
      if (reference !== record.reference || amount !== Number(record.amountKobo) || currency !== 'NGN' ||
          emailAddress(details.customer?.email) !== record.email) {
        throw new Error('Verified transaction does not match the stored payment');
      }
      if (record.status !== status) {
        record = await store.savePayment({
          ...record, status, checkoutUrl: '', paidAt: details.paid_at ?? record.paidAt,
        });
      }
    } else if (active(record.status) && status === 'failed') {
      record = await store.savePayment({ ...record, status, checkoutUrl: '' });
    }
    return { record, provider: status };
  }

  app.post('/api/paystack/webhook', express.raw({ type: 'application/json', limit: '128kb' }), async (req, res) => {
    if (!store || !gateway || !gateway.signed(req.body, req.headers, clock())) return res.sendStatus(401);
    let event;
    try { event = JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }
    const reference = event?.data?.reference;
    if (event?.event === 'charge.success' && typeof reference === 'string' && paymentRef.test(reference)) {
      await serial(async () => {
        const record = await store.getPayment(reference);
        if (record && record.status !== 'success') {
          const checked = await reconcile(record);
          if (checked.record.status !== 'success') throw new Error('Paystack success not yet verifiable');
        }
      });
    }
    res.sendStatus(200);
  });

  app.use('/api', express.json({ limit: '12kb' }), (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'POST' && req.get('origin') && req.get('origin') !== origin) {
      return next(error(403, 'Please submit this form from the retreat website.'));
    }
    next();
  });
  app.get('/api/state', async (req, res) => {
    const email = session(req);
    const shared = { available, demo, closesAt, registrationOpen: clock() < closesAt };
    if (!email || !store) return res.json(shared);
    if (!await store.registration(email)) return res.json({ ...shared, email });
    const records = await store.getPayments(email);
    const total = totals(records);
    // An email lookup is not proof of ownership. Return only the information needed to pay.
    res.json({
      ...shared, email, registered: true,
      confirmations: records.filter(record => record.status === 'success').map(record => Number(record.amountKobo)),
      paid: total.paid, balance: total.balance, mode: total.mode, installments, installmentNumber: total.count + 1,
      pending: Boolean(total.current), paymentEnabled, testPayments: gateway?.test === true,
      whatsapp: total.balance === 0 && paymentEnabled ? whatsapp : null,
    });
  });

  app.post('/api/login', async (req, res) => {
    if (!available) throw error(503, 'Email sign-in and registration aren’t available yet.');
    prune();
    limit(`login:ip:${req.ip}`, 35, 15 * minutes);
    const email = emailAddress(req.body?.email);
    if (!validEmail(email)) throw error(400, 'Enter a valid email address.');
    if (!await store.eligible(email)) throw error(404, 'We couldn’t find that email. Check the address or register first.');
    setSession(res, email);
    res.json({ ok: true });
  });
  app.post('/api/registration', async (req, res) => {
    if (!available) throw error(503, 'Registration isn’t available yet.');
    prune();
    limit(`registration:ip:${req.ip}`, 20, 15 * minutes);
    const email = session(req) ?? emailAddress(req.body?.email);
    if (!validEmail(email)) throw error(400, 'Enter a valid email address.');
    await serial(() => {
      const now = clock();
      if (now >= closesAt) throw error(409, 'Registration closed on 15 January 2027.');
      return store.saveRegistration(dataFor(req.body ?? {}, email, now));
    });
    setSession(res, email);
    res.json({ ok: true });
  });
  app.post('/api/logout', (req, res) => {
    res.clearCookie(cookie, cookieOptions).json({ ok: true });
  });

  app.post('/api/checkout', async (req, res) => {
    const email = auth(req);
    limit(`checkout:${email}`, 10, 5 * minutes);
    if (!paymentEnabled) throw error(503, 'Online payment isn’t available yet.');
    const mode = req.body?.mode;
    const result = await serial(async () => {
      if (!await store.registration(email)) throw error(409, 'Complete your registration before paying.');
      const total = totals(await store.getPayments(email));
      let record = total.current;
      if (record) {
        const checked = await reconcile(record);
        record = checked.record;
        if (record.status === 'created' && checked.provider === 'abandoned') {
          // A prior initialization reached Paystack but its link was never saved or issued.
          record = await store.savePayment({ ...record, status: 'abandoned' });
        }
        if (!active(record.status)) return { refresh: true };
        if (record.checkoutUrl) return { url: record.checkoutUrl };
        if (checked.provider) throw error(409, 'Your last payment is still processing. Check again in a few minutes.');
      } else {
        if (!total.balance) return { refresh: true };
        const choice = total.mode || mode;
        if (!['full', 'installments'].includes(choice)) throw error(400, 'Choose how you would like to pay.');
        const amountKobo = choice === 'installments' ? Math.min(installments[total.count], total.balance) : total.balance;
        record = await store.savePayment({
          reference: `well2027-${randomBytes(16).toString('hex')}`, email, mode: choice, amountKobo,
          status: 'created', checkoutUrl: '', createdAt: new Date(clock()).toISOString(), paidAt: '',
        });
      }
      const url = await gateway.open({ ...record, amountKobo: Number(record.amountKobo) });
      await store.savePayment({ ...record, checkoutUrl: url, status: 'pending' });
      return { url };
    });
    res.json(result);
  });
  app.post('/api/verify-payment', async (req, res) => {
    const email = auth(req);
    const reference = req.body?.reference;
    limit(`payment-check:${email}`, 16, 5 * minutes);
    if (!gateway || (reference !== undefined && (typeof reference !== 'string' || !paymentRef.test(reference)))) {
      throw error(400, 'Invalid payment reference.');
    }
    const result = await serial(async () => {
      let record;
      if (reference) record = await store.getPayment(reference);
      else {
        const payments = await store.getPayments(email);
        record = totals(payments).current ?? payments.at(-1);
      }
      if (record?.email !== email) throw error(404, 'Payment not found.');
      if (demo && req.body?.demoComplete && active(record.status)) gateway.finish(record.reference);
      return reconcile(record);
    });
    res.json({ status: result.record.status });
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'Page not found.' }));
  app.use('/assets', express.static(`${root}assets`, { maxAge: '1d' }));
  app.use('/fonts/dm', express.static(`${root}node_modules/@fontsource-variable/dm-sans/files`, { maxAge: '7d' }));
  app.use('/fonts/cg', express.static(`${root}node_modules/@fontsource/cormorant-garamond/files`, { maxAge: '7d' }));
  app.get('/portal', (req, res) => res.sendFile(`${root}public/portal.html`));
  app.use(express.static(`${root}public`));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 503;
    if (status >= 500) console.error(`Retreat service error: ${req.method} ${req.path}`);
    res.status(status).json({ error: status < 500 ? err.message : 'Something is temporarily unavailable. Please try again shortly.' });
  });
  return app;
}
