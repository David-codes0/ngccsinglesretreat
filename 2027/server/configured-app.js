import { randomBytes } from 'node:crypto';
import { createApp } from './app.js';
import { googleStore, memoryStore } from './sheets.js';
import { demoPaystack, paystack } from './paystack.js';

export function appOrigin(env, { demo = false, port = Number(env.PORT || 3000) } = {}) {
  const local = `http://localhost:${port}`;
  if (demo) return local;
  const deploymentHost = env.VERCEL_ENV === 'production'
    ? env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL
    : env.VERCEL_URL;
  return new URL(env.APP_ORIGIN || (deploymentHost ? `https://${deploymentHost}` : local)).origin;
}

// Accepts a group invite (chat.whatsapp.com) or a direct chat link (wa.me).
// A bad link must not take the site down: paid attendees are told the link will be shared instead.
export function groupLink(value) {
  const raw = String(value).trim().replace(/^["']|["']$/g, '');
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    url.protocol = 'https:';
    const host = url.hostname.replace(/^www\./, '');
    if (host === 'chat.whatsapp.com' && /^\/(invite\/)?[A-Za-z0-9_-]+\/?$/.test(url.pathname)) return url.href;
    if (host === 'wa.me' && /^\/(\+?\d{7,15}|message\/[A-Za-z0-9_-]+)\/?$/.test(url.pathname)) {
      return `https://wa.me${url.pathname.replace('/+', '/')}${url.search}`;
    }
  } catch {}
  console.error('Ignoring WHATSAPP_GROUP_URL: use a https://chat.whatsapp.com/ invite or a https://wa.me/ link.');
  return undefined;
}

export function configuredApp(env, { demo = false, app } = {}) {
  if (demo && env.NODE_ENV === 'production') throw new Error('Demo mode is local only.');
  const origin = appOrigin(env, { demo });
  let store, gateway, whatsapp;
  const secret = demo ? randomBytes(32).toString('hex') : env.SESSION_SECRET;
  if (demo) {
    store = memoryStore(['returning@example.com']);
    gateway = demoPaystack('');
    whatsapp = '/portal?demo_group=1';
  } else {
    if (env.GOOGLE_SHEETS_ENABLED === 'true') {
      if (!secret || secret.length < 32) throw new Error('Set SESSION_SECRET to a random secret of at least 32 characters.');
      store = googleStore({
        id: env.GOOGLE_SHEET_ID || '1eG1tkcNTyBDPnWlAn_Ihr3gv6r1HgQCbUprbYzynBIQ',
        credentials: env.GOOGLE_SERVICE_ACCOUNT_JSON ? JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON) : undefined,
        legacyGid: Number(env.GOOGLE_EXISTING_EMAILS_GID || 0),
      });
    }
    if (env.PAYSTACK_SECRET_KEY) {
      if (!origin.startsWith('https:')) throw new Error('Paystack requires an HTTPS APP_ORIGIN for callbacks.');
      gateway = paystack({ key: env.PAYSTACK_SECRET_KEY, webhookSecret: env.PAYSTACK_WEBHOOK_SECRET, origin });
    }
    if (env.WHATSAPP_GROUP_URL) whatsapp = groupLink(env.WHATSAPP_GROUP_URL);
    if (env.NODE_ENV === 'production' && !origin.startsWith('https:')) throw new Error('Set APP_ORIGIN to the public HTTPS address.');
  }
  return createApp({ app, store, gateway, secret, origin, whatsapp, demo, trustProxy: Number(env.TRUST_PROXY_HOPS || (env.VERCEL ? 1 : 0)) });
}
