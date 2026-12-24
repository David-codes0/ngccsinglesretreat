# The Well — Singles Retreat 2027

The public landing page is `/`, and the registration and payment portal is `/portal`. Both run on the same Node.js server (Node 22.9 or newer).

## Local preview

```sh
npm ci
npm run preview
```

Open [localhost:3000](http://localhost:3000). Preview mode keeps data in memory and simulates Paystack and the WhatsApp invite without charging anything. Register with a sample address, or sign in with `returning@example.com` to try the workflow for an email already in the sheet. Preview respects the event dates and registration deadline. Run `npm test` for the automated flow tests.

## Set up the live portal

Copy `.env.example` to `.env` for development. On the host, set the same values through the host’s environment/secrets settings. On a standalone Node host, run `npm ci` and `npm start`. Set `NODE_ENV=production` and `APP_ORIGIN` to the canonical public **HTTPS** site address. If you have a reverse proxy, set `TRUST_PROXY_HOPS` to the actual number of trusted hops. `openssl rand -hex 32` can generate a `SESSION_SECRET`.

On **Vercel**, set the project's **Root Directory** to `2027`. The repository's `vercel.json` enables Express for `/api/*` and serves the landing page and portal separately from `public`. In **Settings → Environment Variables**, set the Production values `APP_ORIGIN` (for example `https://ngccsinglesretreat-2027.vercel.app`), `SESSION_SECRET`, `GOOGLE_SHEETS_ENABLED=true`, and `GOOGLE_SERVICE_ACCOUNT_JSON` (the complete key JSON). Redeploy after changing variables. Skip `GOOGLE_APPLICATION_CREDENTIALS` unless the key is mounted as a file on the host. A temporary hidden tab named `_Well 2027 Write Lock` coordinates concurrent registration and payment updates across function instances.

1. **Google Sheets:** Enable the Google Sheets API in your Google Cloud project, create or attach a service account, and share the [retreat spreadsheet](https://docs.google.com/spreadsheets/d/1eG1tkcNTyBDPnWlAn_Ihr3gv6r1HgQCbUprbYzynBIQ/edit) with its email as **Editor**. Set `GOOGLE_SHEETS_ENABLED=true`. Supply credentials via the host’s attached service account, `GOOGLE_APPLICATION_CREDENTIALS` (a secret file path), or `GOOGLE_SERVICE_ACCOUNT_JSON` (the JSON in a secret environment variable). No public spreadsheet sharing is needed.
2. **Email-only sign-in:** The app reads the tab with `gid=0` by default, using an `Email` or `Email Address` header in row 1 (within columns A–Z). Override `GOOGLE_EXISTING_EMAILS_GID` if needed. That tab is only read: its emails can sign in and fill in the 2027 form if not already registered. It does not import historical payments. The app saves new registrations and payments in `Retreat 2027 - Registrations` and `Retreat 2027 - Payments` in the same spreadsheet. Keep their headers in place, and do not manually edit or sort the app-managed rows during registration or checkout. There is no password, code, or email sender to configure.
3. **Paystack:** Set `PAYSTACK_SECRET_KEY` and configure the webhook as `https://YOUR-DOMAIN/api/paystack/webhook`. If your Paystack dashboard issues a separate webhook signing secret, set `PAYSTACK_WEBHOOK_SECRET` too. Try the test key first on a staging site with a separate Sheet and test WhatsApp invite. Never put a secret key in frontend code or in chat.
4. **WhatsApp:** Set `WHATSAPP_GROUP_URL` to the `https://chat.whatsapp.com/…` invite. Checkout is enabled only when the payment key and invitation are both configured. The portal shows the link after the server verifies the full fee for that email. Since email-only sign-in does not verify ownership, anyone who knows a registered email can see its payment summary and, if fully paid, the invitation. Registration answers and completed transaction references stay off the portal. WhatsApp’s join approval can be used to review membership.

Before sharing the site, register using a test address, confirm that the row appears in Sheets and the same email can sign back in, then check the Paystack return and webhook in test mode. There are no live credentials or live transactions in this project.

## Event and payment settings

- The working dates are **Friday, 12 February – Saturday, 13 February 2027**. The brief said 2026 in the date line, but only 2027 matches the weekdays and the retreat title. The countdown uses **8:00 a.m. WAT** as a placeholder start time; update `startsAt` in `public/event.js` when the actual time is confirmed.
- Registration closes at the end of **15 January 2027 WAT**. Existing attendees can still sign in and complete payment after registration closes.
- The relationship question uses **Yes / No**; the brief repeated the sex options.
- Attendees choose **1, 2, or 3 installments** on the registration form. The portal then shows one payment button per installment: **₦25,000**; **₦12,500 + ₦12,500**; or **₦8,334 + ₦8,333 + ₦8,333**. Attendees pay Paystack’s local fee on top of each installment (1.5% + ₦100, ₦100 waived under ₦2,500, capped at ₦2,000), grossed up and rounded up to the naira so the full installment reaches the organiser. For example, ₦8,334 is charged as ₦8,563 and ₦25,000 as ₦25,483. The fee is logged as `feeKobo` in the Payments tab and is not counted toward the ₦25,000. International cards cost more on Paystack’s side, and that difference is absorbed by the organiser. Installments are initiated by the attendee, not charged automatically. Each attendee’s row in `Retreat 2027 - Registrations` shows their plan (`installmentCount`) and progress (`installmentsPaid`, `amountPaid` and `balance` in naira, `paymentStatus` of Not paid / Part paid / Fully paid, `lastPaymentAt`), updated whenever Paystack confirms a payment. Each transaction is also logged in `Retreat 2027 - Payments` (amounts in kobo). If a transaction is refunded or disputed in Paystack outside the app, review it and the attendee’s WhatsApp access manually.
