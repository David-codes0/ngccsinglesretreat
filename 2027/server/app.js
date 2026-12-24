import express from 'express';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { closesAt, fee, processingFee, scheduleFor } from '../public/event.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const minutes = 60_000;
const sessionAge = 7 * 24 * 60 * minutes;
const emailAddress = value => String(value ?? '').trim().toLowerCase();
const validEmail = email => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const paymentRef = /^well2027-[a-f0-9]{32}$/;
const active = status => ['created', 'pending'].includes(status);
const error = (status, message) => Object.assign(new Error(message), { status });
const equality = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function planCount(value) {
  const count = Number(value);
  return Number.isInteger(count) && count >= 1 && count <= 3 ? count : null;
}

function dataFor(body, email, now) {
  const name = String(body.name ?? '').trim();
  const whatsapp = String(body.whatsapp ?? '').trim().replace(/[\s().-]/g, '');
  const { sex, relationship, membership } = body;
  const installmentCount = planCount(body.installmentCount);
  if (name.length < 2 || name.length > 100) throw error(400, 'Enter your full name.');
  if (!/^\+?[0-9]{7,15}$/.test(whatsapp)) throw error(400, 'Enter a valid WhatsApp number, including the country code if needed.');
  if (!['Male', 'Female'].includes(sex) || !['Yes', 'No'].includes(relationship) ||
      !['Yes (NGCC Eruwa)', 'Yes (NGCC Ibadan)', 'No'].includes(membership)) {
    throw error(400, 'Choose an answer for each registration question.');
  }
  if (!installmentCount) throw error(400, 'Choose how many installments you will pay in.');
  return {
    email, name, sex, relationship, whatsapp, membership,
    registeredAt: new Date(now).toISOString(), installmentCount: String(installmentCount),
    ...progress([], installmentCount),
  };
}

// The organiser-facing summary on each registration row, in naira.
function progress(records, installmentCount) {
  const total = totals(records, installmentCount);
  const lastPaymentAt = records.filter(record => record.status === 'success').map(record => record.paidAt).filter(Boolean).sort().at(-1) ?? '';
  return {
    installmentsPaid: total.count, amountPaid: total.paid / 100, balance: total.balance / 100,
    paymentStatus: total.balance === 0 ? 'Fully paid' : total.count ? 'Part paid' : 'Not paid', lastPaymentAt,
  };
}

// amountKobo counts toward the retreat fee; feeKobo is the Paystack charge the attendee pays on top.
const charged = record => Number(record.amountKobo) + Number(record.feeKobo || 0);

function totals(records, installmentCount = 3) {
  const schedule = scheduleFor(installmentCount) ?? scheduleFor(3);
  const success = records.filter(record => record.status === 'success');
  const paid = success.reduce((sum, record) => sum + Number(record.amountKobo), 0);
  const current = records.findLast(record => active(record.status));
  return {
    paid, balance: Math.max(fee - paid, 0), current, count: success.length,
    schedule, nextAmount: Math.min(schedule[success.length] ?? 0, Math.max(fee - paid, 0)),
  };
}

export function createApp({ app = express(), store, gateway, secret, origin, whatsapp, demo = false, trustProxy = 0, clock = Date.now }) {
  const cookie = 'well_session';
  const limits = new Map();
  const available = Boolean(store && secret);
  const paymentEnabled = Boolean(gateway);
  // The live store coordinates writers across instances. Keep the same
  // read/modify/write ordering in the local, in-memory preview.
  let queue = Promise.resolve();
  function mutate(fn) {
    if (store?.withMutation) return store.withMutation(fn);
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
      if (reference !== record.reference || amount !== charged(record) || currency !== 'NGN' ||
          emailAddress(details.customer?.email) !== record.email) {
        throw new Error('Verified transaction does not match the stored payment');
      }
      if (record.status !== status) {
        record = await store.savePayment({
          ...record, status, checkoutUrl: '', paidAt: details.paid_at ?? record.paidAt,
        });
        const person = await store.registration(record.email);
        if (person) {
          await store.updateRegistration(record.email, progress(
            await store.getPayments(record.email), planCount(person.installmentCount) ?? 3,
          ));
        }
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
      await mutate(async () => {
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
    const person = await store.registration(email);
    if (!person) return res.json({ ...shared, email });
    const installmentCount = planCount(person.installmentCount) ?? 3;
    const records = await store.getPayments(email);
    const total = totals(records, installmentCount);
    // An email lookup is not proof of ownership. Return only the information needed to pay.
    res.json({
      ...shared, email, registered: true, installmentCount,
      schedule: total.schedule, confirmations: total.schedule.map((_, index) => {
        const paid = records.filter(record => record.status === 'success')[index];
        return {
          number: index + 1, amountKobo: total.schedule[index],
          feeKobo: index === total.count && total.current ? Number(total.current.feeKobo || 0) : processingFee(total.schedule[index]),
          status: paid ? 'paid' : index === total.count ? (total.current ? 'pending' : 'due') : 'upcoming',
        };
      }),
      paid: total.paid, balance: total.balance, nextAmount: total.nextAmount,
      pending: Boolean(total.current), paymentEnabled, testPayments: gateway?.test === true,
      whatsapp: total.balance === 0 ? whatsapp ?? null : null,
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
    await mutate(() => {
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
    const result = await mutate(async () => {
      const person = await store.registration(email);
      if (!person) throw error(409, 'Complete your registration before paying.');
      const installmentCount = planCount(person.installmentCount) ?? 3;
      const total = totals(await store.getPayments(email), installmentCount);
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
        if (!total.balance || !total.nextAmount) return { refresh: true };
        record = await store.savePayment({
          reference: `well2027-${randomBytes(16).toString('hex')}`, email,
          mode: installmentCount === 1 ? 'full' : `installments:${installmentCount}`,
          amountKobo: total.nextAmount, status: 'created', checkoutUrl: '',
          createdAt: new Date(clock()).toISOString(), paidAt: '', feeKobo: processingFee(total.nextAmount),
        });
      }
      const url = await gateway.open({ ...record, amountKobo: charged(record) });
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
    const result = await mutate(async () => {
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
