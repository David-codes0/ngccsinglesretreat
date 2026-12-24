import { fee, naira } from './event.js';

const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
let view = params.get('view') === 'login' ? 'login' : 'register';
let callback = params.get('reference') || params.get('trxref');
let demoCheckout = params.get('demo_checkout');
let demoGroup = params.has('demo_group');
let state;
const toggle = (id, show) => { $(id).hidden = !show; };
const text = (id, value) => { $(id).textContent = value; };

function message(id, value = '') {
  text(id, value);
  toggle(id, Boolean(value));
}
const fail = value => message('#portal-error', value);
const note = value => message('#portal-notice', value);

async function api(path, body) {
  let response;
  try {
    response = await fetch(`/api/${path}`, body ? {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    } : undefined);
  } catch { throw new Error('Can’t reach the portal. Check your connection and try again.'); }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Something went wrong. Please try again.');
  return result;
}

function showGuest() {
  toggle('#guest', true);
  toggle('#register-pane', view === 'register');
  toggle('#login-pane', view === 'login');
  toggle('#registration-email', !state.email);
  $('#registration-email input').required = !state.email;
  toggle('.portal-tabs', !state.email);
  for (const link of document.querySelectorAll('[data-view]')) {
    if (link.dataset.view === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

function mainPane() {
  for (const id of ['#portal-loading', '#guest', '#dashboard', '#demo-checkout', '#demo-group']) toggle(id, false);
  toggle('#demo-notice', state.demo);
  toggle('#signed-in-email', Boolean(state.email && !state.registered));
  if (state.email && !state.registered) text('#signed-in-address', `Signed in as ${state.email}`);
  if (!state.available) {
    note('The registration portal is being set up. You can still view retreat details or contact the organisers below.');
    return;
  }
  if (state.registered) {
    if (state.demo && demoCheckout && state.pending) toggle('#demo-checkout', true);
    else if (state.demo && demoGroup && state.whatsapp) toggle('#demo-group', true);
    else dashboard();
    return;
  }
  if (!state.registrationOpen) {
    note('Registration closed on 15 January 2027. Already registered? Sign in to check your payment and WhatsApp access.');
    view = 'login';
    if (state.email) {
      note('Registration is closed and this email does not have a completed registration.');
      return;
    }
  }
  if (state.email) view = 'register';
  if (callback && !state.email) view = 'login';
  showGuest();
  if (!state.registrationOpen) toggle('[data-view=register]', false);
}

function installmentLabel(count) {
  if (count === 1) return '1 payment of ₦25,000';
  if (count === 2) return '2 installments';
  return '3 installments';
}

function renderInstallments() {
  const list = $('#installment-buttons');
  list.replaceChildren(...state.confirmations.map(item => {
    const row = document.createElement('div');
    row.className = 'installment-row';
    row.dataset.status = item.status;
    const copy = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = state.installmentCount === 1 ? 'Full payment' : `Installment ${item.number} of ${state.installmentCount}`;
    const amount = document.createElement('small');
    const due = item.amountKobo + (item.feeKobo ?? 0);
    amount.textContent = item.status === 'paid' || !item.feeKobo
      ? naira(item.amountKobo)
      : `${naira(item.amountKobo)} + ${naira(item.feeKobo)} Paystack fee`;
    copy.append(title, amount);
    row.append(copy);
    if (item.status === 'paid') {
      const tag = document.createElement('span');
      tag.className = 'status-tag';
      tag.textContent = 'Paid';
      row.append(tag);
    } else if (item.status === 'upcoming') {
      const tag = document.createElement('span');
      tag.className = 'status-tag';
      tag.textContent = 'Next after current payment';
      row.append(tag);
    } else if (state.paymentEnabled) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button solid';
      button.textContent = item.status === 'pending' ? `Resume ${naira(due)}` : `Pay ${naira(due)}`;
      button.addEventListener('click', async () => {
        fail();
        note();
        button.disabled = true;
        try {
          const result = await api('checkout', {});
          if (result.url) location.assign(result.url);
          else { await refresh(); note('Payment status updated.'); }
        } catch (err) { fail(err.message); }
        finally { button.disabled = false; }
      });
      row.append(button);
    }
    return row;
  }));
}

function dashboard() {
  toggle('#dashboard', true);
  text('#account-email', state.email);
  text('#paid', naira(state.paid));
  text('#balance', naira(state.balance));
  const progress = $('#payment-progress');
  progress.max = fee;
  progress.value = state.paid;
  const fullyPaid = !state.balance;
  toggle('#confirmed', fullyPaid);
  toggle('#group-link', Boolean(state.whatsapp));
  const directChat = Boolean(state.whatsapp?.startsWith('https://wa.me/'));
  text('#confirmed-copy', !state.whatsapp
    ? 'Your full payment is confirmed. The organisers will share the retreat WhatsApp group link with you.'
    : directChat
      ? 'Your full payment is confirmed. Message the organisers on WhatsApp to be added to the retreat group.'
      : 'Your full payment is confirmed. Join the retreat WhatsApp group for updates.');
  if (state.whatsapp && !state.demo) {
    $('#group-link').firstChild.textContent = directChat ? 'Message us on WhatsApp ' : 'Join the WhatsApp group ';
  }
  if (state.whatsapp) $('#group-link').href = state.whatsapp;
  else $('#group-link').removeAttribute('href');
  toggle('#payment-box', !fullyPaid);
  toggle('#check-payment', Boolean(state.pending && state.paymentEnabled));
  if (!state.paymentEnabled) {
    text('#payment-copy', `Your registration is saved (${installmentLabel(state.installmentCount)}). Online payment will be available once checkout is set up.`);
  } else if (state.pending) {
    text('#payment-copy', 'There’s an open payment. Resume checkout below or check its status if you’ve already paid.');
  } else if (state.installmentCount === 1) {
    text('#payment-copy', state.testPayments ? 'Test checkout only. No real payments will be collected.' : 'Pay the full retreat fee securely with Paystack.');
  } else {
    text('#payment-copy', `You chose ${state.installmentCount} installments. Pay them in order using the buttons below.`);
  }
  renderInstallments();
}

async function refresh() {
  state = await api('state');
  mainPane();
  if (callback && state.registered) {
    const reference = callback;
    callback = null;
    history.replaceState(null, '', '/portal');
    await checkPayment(reference);
  }
}

async function checkPayment(reference, demoComplete = false) {
  const result = await api('verify-payment', { reference, demoComplete });
  if (demoComplete) {
    demoCheckout = null;
    history.replaceState(null, '', '/portal');
  }
  await refresh();
  if (result.status === 'success') note(state.balance ? 'Payment confirmed. Your balance has been updated.' : 'Your full payment is confirmed. Your WhatsApp invitation is ready.');
  else if (['failed', 'reversed'].includes(result.status)) note('This payment didn’t go through. You can try again.');
  else note('Paystack hasn’t confirmed this payment yet. You can check again shortly.');
}

function action(selector, eventName, handle) {
  $(selector).addEventListener(eventName, async event => {
    event.preventDefault();
    const owner = event.currentTarget;
    const form = eventName === 'submit' ? owner : null;
    const button = form?.querySelector('button[type=submit]') ?? owner;
    fail();
    note();
    button.disabled = true;
    try { await handle(form ? Object.fromEntries(new FormData(form)) : undefined); }
    catch (err) { fail(err.message); }
    finally { button.disabled = false; }
  });
}

action('#register-form', 'submit', async data => {
  await api('registration', data);
  $('#register-form').reset();
  await refresh();
});
action('#login-form', 'submit', async data => {
  await api('login', data);
  $('#login-form').reset();
  await refresh();
});
async function logout() {
  await api('logout', {});
  view = 'login';
  history.replaceState(null, '', '/portal?view=login');
  await refresh();
}
action('[data-logout]', 'click', logout);
action('#onboarding-logout', 'click', logout);
action('#check-payment', 'click', () => checkPayment());
action('#finish-demo', 'click', () => checkPayment(demoCheckout, true));

refresh().catch(err => {
  toggle('#portal-loading', false);
  fail(err.message);
});
