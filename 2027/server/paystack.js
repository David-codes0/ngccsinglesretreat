import { createHmac, timingSafeEqual } from 'node:crypto';

const digest = (secret, body, prefix = '') => createHmac('sha512', secret).update(prefix).update(body).digest();
const matches = (hex, expected) => /^[0-9a-f]{128}$/.test(hex ?? '') && timingSafeEqual(Buffer.from(hex, 'hex'), expected);

export function paystack({ key, webhookSecret, origin }) {
  async function request(path, options = {}) {
    const response = await fetch(`https://api.paystack.co/transaction/${path}`, {
      ...options,
      signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    });
    const body = await response.json();
    if (path.startsWith('verify/') && response.status === 404) return null;
    if (!response.ok || !body.status) throw new Error(`Paystack request failed (${response.status})`);
    return body.data;
  }
  return {
    test: key.startsWith('sk_test_'),
    async open(record) {
      const { authorization_url } = await request('initialize', {
        method: 'POST',
        body: JSON.stringify({
          email: record.email, amount: record.amountKobo, currency: 'NGN', reference: record.reference,
          callback_url: `${origin}/portal`, channels: ['card', 'bank', 'bank_transfer', 'ussd'],
        }),
      });
      if (new URL(authorization_url).origin !== 'https://checkout.paystack.com') throw new Error('Unexpected Paystack checkout origin');
      return authorization_url;
    },
    verify(reference) { return request(`verify/${encodeURIComponent(reference)}`); },
    signed(raw, headers, now) {
      if (!Buffer.isBuffer(raw)) return false;
      const modern = headers['paystack-signature'];
      if (modern) {
        if (!webhookSecret || typeof modern !== 'string') return false;
        const parts = modern.split(',').map(part => part.trim());
        const times = parts.filter(part => /^t=/.test(part));
        if (times.length !== 1 || !/^t=\d+$/.test(times[0])) return false;
        const t = Number(times[0].slice(2));
        if (Math.abs(Math.floor(now / 1000) - t) > 300) return false;
        const expected = digest(webhookSecret, raw, `${t}.`);
        return parts.some(part => matches(/^v1=whk_[^:]+:([0-9a-f]+)$/.exec(part)?.[1], expected));
      }
      return matches(headers['x-paystack-signature'], digest(key, raw));
    },
  };
}

export function demoPaystack(origin) {
  const transactions = new Map();
  return {
    test: true,
    async open(record) {
      transactions.set(record.reference, {
        reference: record.reference, customer: { email: record.email }, amount: record.amountKobo, currency: 'NGN', status: 'abandoned',
      });
      return `${origin}/portal?demo_checkout=${record.reference}`;
    },
    async verify(reference) { return transactions.get(reference) ?? null; },
    finish(reference) {
      const transaction = transactions.get(reference);
      if (transaction) Object.assign(transaction, { status: 'success', paid_at: new Date().toISOString() });
    },
    signed() { return false; },
  };
}
