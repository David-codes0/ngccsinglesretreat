import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { stat } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../server/app.js';
import { appOrigin, configuredApp } from '../server/configured-app.js';
import { demoPaystack, paystack } from '../server/paystack.js';
import { memoryStore } from '../server/sheets.js';
import { closesAt, fee, processingFee, scheduleFor } from '../public/event.js';

const group = 'https://chat.whatsapp.com/test-group';
const key = 'sk_test_local_suite';
const draft = {
  name: 'Test Attendee', sex: 'Female', relationship: 'No',
  whatsapp: '+234 812 555 0111', membership: 'No', installmentCount: '3',
};
const realtime = Date.parse('2026-12-12T12:00:00Z');

async function setup(t, overrides = {}) {
  const { legacy = [], gateway, demo = true, ...rest } = overrides;
  const stored = memoryStore(legacy);
  const service = gateway || demoPaystack('');
  const server = createApp({
    store: stored, gateway: service,
    secret: 'integration-tests-only-secret-values', clock: () => realtime, whatsapp: group, demo, ...rest,
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie;
    return async (path, body, headers = {}) => {
      const response = await fetch(`${base}/api/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.headers.get('set-cookie')) [cookie] = response.headers.get('set-cookie').split(';');
      const type = response.headers.get('content-type');
      return { status: response.status, headers: response.headers, ...(type?.includes('json') ? await response.json() : {}) };
    };
  };
  return { client, stored, base };
}

async function register(client, email) {
  const result = await client('registration', { ...draft, email });
  assert.equal(result.status, 200);
  assert.match(result.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
}

test('registers immediately and signs back in with just the email, without exposing registration answers', async t => {
  const { client, stored } = await setup(t, { demo: false });
  const api = client();
  assert.equal((await api('checkout', { mode: 'full' })).status, 401);
  assert.equal((await api('registration', { ...draft, email: 'not-an-email' })).status, 400);
  await register(api, '  Test@Example.com  ');
  assert.equal((await stored.registration('test@example.com')).whatsapp, '+2348125550111');
  assert.equal((await stored.registration('test@example.com')).installmentCount, '3');
  const state = await api('state');
  assert.equal(state.registered, true);
  assert.equal(state.email, 'test@example.com');
  assert.equal(state.balance, fee);
  assert.equal(state.installmentCount, 3);
  assert.deepEqual(state.schedule, scheduleFor(3));
  for (const field of ['person', 'name', 'sex', 'relationship', 'membership']) assert.equal(Object.hasOwn(state, field), false);
  assert.equal(state.whatsapp, null);
  assert.equal((await api('logout', {})).status, 200);
  assert.equal((await api('state')).email, undefined);
  const returning = client();
  const login = await returning('login', { email: 'TEST@EXAMPLE.COM' });
  assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  assert.equal((await returning('state')).registered, true);
  assert.equal((await returning('registration', { ...draft, name: 'Ignored overwrite', email: 'other@example.com' })).status, 200);
  assert.equal((await stored.registration('test@example.com')).name, draft.name);
  assert.equal(await stored.registration('other@example.com'), null);
  assert.equal((await returning('code', {})).status, 404);
});

test('accepts a legacy sheet email without treating it as registered or paid', async t => {
  const { client } = await setup(t, { legacy: ['legacy@example.com'] });
  const api = client();
  const unknown = await api('login', { email: 'unknown@example.com' });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.headers.get('set-cookie'), null);
  assert.equal((await api('login', { email: 'legacy@example.com' })).status, 200);
  const state = await api('state');
  assert.equal(state.email, 'legacy@example.com');
  assert.equal(state.registered, undefined);
  assert.equal((await api('checkout', { mode: 'full' })).status, 409);
  assert.equal((await api('registration', draft)).status, 200);
  assert.equal((await api('state')).balance, fee);
});

test('preserves one outstanding charge, balances all three installments, and protects other attendees', async t => {
  const { client, stored } = await setup(t);
  const api = client(), other = client();
  const schedule = scheduleFor(3);
  await register(api, 'one@example.com');
  await register(other, 'two@example.com');
  assert.equal(schedule.reduce((a, b) => a + b), fee);
  let paid = 0;
  for (const [index, amount] of schedule.entries()) {
    const [checkout, repeat] = await Promise.all([api('checkout', {}), api('checkout', {})]);
    assert.equal(checkout.status, 200);
    assert.equal(checkout.url, repeat.url);
    assert.equal(checkout.url, (await api('checkout', {})).url);
    const reference = new URL(checkout.url, 'http://localhost').searchParams.get('demo_checkout');
    let state = await api('state');
    assert.equal(state.whatsapp, null);
    assert.equal(state.pending, true);
    assert.equal(state.confirmations[index].status, 'pending');
    assert.equal((await stored.getPayment(reference)).amountKobo, amount);
    assert.equal(JSON.stringify(state).includes(reference), false);
    assert.equal((await other('verify-payment', { reference, demoComplete: true })).status, 404);
    assert.equal((await api('verify-payment', {})).status, 'pending');
    assert.equal((await api('verify-payment', { reference, demoComplete: true })).status, 'success');
    assert.equal((await api('verify-payment', { reference, demoComplete: true })).status, 'success');
    paid += amount;
    state = await api('state');
    assert.equal(state.paid, paid);
    assert.equal(state.balance, fee - paid);
    assert.equal(state.confirmations.filter(item => item.status === 'paid').length, index + 1);
    assert.equal(state.whatsapp, index < 2 ? null : group);
  }
  assert.equal((await api('checkout', {})).refresh, true);
});

test('uses the chosen installment plan for one or two payments', async t => {
  const { client, stored } = await setup(t);
  const once = client();
  assert.equal((await once('registration', { ...draft, email: 'once@example.com', installmentCount: '1' })).status, 200);
  let state = await once('state');
  assert.equal(state.installmentCount, 1);
  assert.deepEqual(state.schedule, [fee]);
  assert.equal(state.confirmations.length, 1);
  const full = await once('checkout', {});
  assert.equal((await stored.getPayment(new URL(full.url, 'http://localhost').searchParams.get('demo_checkout'))).amountKobo, fee);
  assert.equal((await once('verify-payment', {
    reference: new URL(full.url, 'http://localhost').searchParams.get('demo_checkout'), demoComplete: true,
  })).status, 'success');
  assert.equal((await once('state')).whatsapp, group);
  assert.equal(processingFee(fee), 48_300);
  assert.equal(processingFee(833_400), 22_900);

  const twice = client();
  const halves = scheduleFor(2);
  assert.equal((await twice('registration', { ...draft, email: 'twice@example.com', installmentCount: '2' })).status, 200);
  state = await twice('state');
  assert.equal(state.installmentCount, 2);
  assert.deepEqual(state.schedule, halves);
  assert.equal(state.confirmations.length, 2);
  assert.deepEqual(pick(await stored.registration('twice@example.com')), {
    installmentsPaid: 0, amountPaid: 0, balance: 25000, paymentStatus: 'Not paid',
  });
  const rows = [];
  for (const amount of halves) {
    const checkout = await twice('checkout', {});
    const reference = new URL(checkout.url, 'http://localhost').searchParams.get('demo_checkout');
    assert.equal((await stored.getPayment(reference)).amountKobo, amount);
    assert.equal((await twice('verify-payment', { reference, demoComplete: true })).status, 'success');
    rows.push(pick(await stored.registration('twice@example.com')));
  }
  assert.deepEqual(rows, [
    { installmentsPaid: 1, amountPaid: 12500, balance: 12500, paymentStatus: 'Part paid' },
    { installmentsPaid: 2, amountPaid: 25000, balance: 0, paymentStatus: 'Fully paid' },
  ]);
  assert.ok((await stored.registration('twice@example.com')).lastPaymentAt);
  assert.equal((await twice('state')).balance, 0);
});

const pick = ({ installmentsPaid, amountPaid, balance, paymentStatus }) => ({ installmentsPaid, amountPaid, balance, paymentStatus });

test('closes new registrations at midnight WAT but preserves payments and returning access', async t => {
  let at = closesAt - 1000;
  const { client } = await setup(t, { clock: () => at });
  const api = client();
  await register(api, 'just-in-time@example.com');
  at = closesAt;
  const late = await client()('registration', { ...draft, email: 'late@example.com' });
  assert.equal(late.status, 409);
  assert.equal(late.headers.get('set-cookie'), null);
  await api('logout', {});
  assert.equal((await api('login', { email: 'just-in-time@example.com' })).status, 200);
  assert.equal((await api('state')).registrationOpen, false);
  assert.equal((await api('checkout', { mode: 'full' })).status, 200);
});

test('confirms a full payment via signed webhook, checks transaction details, and handles duplicate deliveries', async t => {
  const provider = paystack({ key, origin: 'https://well.example' });
  let lookup, verifyCount = 0;
  const gateway = {
    signed: provider.signed,
    async open(record) {
      lookup = {
        reference: record.reference, customer: { email: record.email }, currency: 'NGN',
        amount: 1, status: 'success', paid_at: new Date(realtime).toISOString(),
      };
      return 'https://checkout.paystack.com/example';
    },
    async verify() { verifyCount++; return lookup; },
  };
  const { client } = await setup(t, { gateway });
  const api = client();
  assert.equal((await api('registration', { ...draft, email: 'hook@example.com', installmentCount: '1' })).status, 200);
  await api('checkout', {});
  const event = { event: 'charge.success', data: { reference: lookup.reference } };
  const signature = createHmac('sha512', key).update(JSON.stringify(event)).digest('hex');
  assert.equal((await api('paystack/webhook', event)).status, 401);
  assert.equal((await api('paystack/webhook', event, { 'x-paystack-signature': signature })).status, 503);
  assert.equal((await api('state')).whatsapp, null);
  lookup.amount = fee;
  assert.equal((await api('paystack/webhook', event, { 'x-paystack-signature': signature })).status, 503);
  lookup.amount = fee + processingFee(fee);
  assert.equal((await api('paystack/webhook', event, { 'x-paystack-signature': signature })).status, 200);
  assert.equal((await api('paystack/webhook', event, { 'x-paystack-signature': signature })).status, 200);
  assert.equal(verifyCount, 3);
  assert.equal((await api('state')).whatsapp, group);
});

test('checks current-format Paystack signatures against the raw body and a timestamp', () => {
  const webhookSecret = 'whsec_local_example';
  const provider = paystack({ key, webhookSecret, origin: 'https://well.example' });
  const raw = Buffer.from('{"event": "ping"}');
  const seconds = realtime / 1000;
  const signature = createHmac('sha512', webhookSecret).update(`${seconds}.`).update(raw).digest('hex');
  const headers = { 'paystack-signature': `t=${seconds},v1=whk_example:${signature}` };
  assert.equal(provider.signed(raw, headers, realtime), true);
  assert.equal(provider.signed(raw, headers, realtime + 301_000), false);
  assert.equal(provider.signed(Buffer.from('{"event":"ping"}'), headers, realtime), false);
});

test('serves the landing, portal, and fonts without exposing server source', async t => {
  const { base } = await setup(t);
  for (const path of ['/', '/portal', '/fonts/dm/dm-sans-latin-wght-normal.woff2',
    '/fonts/cg/cormorant-garamond-latin-600-italic.woff2']) {
    assert.equal((await fetch(`${base}${path}`)).status, 200, path);
  }
  assert.equal((await fetch(`${base}/server/app.js`)).status, 404);
});

test('Vercel production exposes the portal API without enabling demo data', async t => {
  const env = {
    NODE_ENV: 'production', VERCEL: '1', VERCEL_ENV: 'production',
    VERCEL_URL: 'retreat-deployment.vercel.app', VERCEL_PROJECT_PRODUCTION_URL: 'retreat.vercel.app',
  };
  assert.equal(appOrigin(env), 'https://retreat.vercel.app');
  assert.equal(appOrigin({ ...env, VERCEL_ENV: 'preview' }), 'https://retreat-deployment.vercel.app');
  assert.equal(appOrigin({ ...env, APP_ORIGIN: 'https://retreat.example' }), 'https://retreat.example');
  const server = configuredApp(env).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/portal?view=login`)).status, 200);
  const response = await fetch(`${base}/api/state`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const state = await response.json();
  assert.equal(state.demo, false);
  assert.equal(state.available, false);
});

test('every recap photo in the landing page is a public JPEG', async t => {
  const { base } = await setup(t);
  const html = await (await fetch(base)).text();
  const photos = [...html.matchAll(/<img\b[^>]*\bsrc="(\/assets\/2026recap\/[^"]+)"/g)].map(([, src]) => src);
  assert.equal(photos.length, 6);
  await Promise.all(photos.map(async src => {
    const file = await stat(new URL(`../public${src}`, import.meta.url));
    assert.ok(file.isFile() && file.size > 0, `${src} is missing from the static deployment`);
    const response = await fetch(`${base}${src}`, { method: 'HEAD' });
    assert.equal(response.status, 200, src);
    assert.equal(response.headers.get('content-type'), 'image/jpeg', src);
  }));
});
