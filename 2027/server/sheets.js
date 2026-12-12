import { GoogleAuth } from 'google-auth-library';
import { sheetMutex } from './sheets-lock.js';

const registrations = {
  title: 'Retreat 2027 - Registrations',
  columns: ['email', 'name', 'sex', 'relationship', 'whatsapp', 'membership', 'registeredAt'],
};
const payments = {
  title: 'Retreat 2027 - Payments',
  columns: ['reference', 'email', 'mode', 'amountKobo', 'status', 'checkoutUrl', 'createdAt', 'paidAt'],
};
const sheetName = title => `'${title.replaceAll("'", "''")}'`;
const lastColumn = schema => String.fromCharCode(64 + schema.columns.length);
const range = schema => `${sheetName(schema.title)}!A:${lastColumn(schema)}`;
const normalized = value => String(value ?? '').trim().toLowerCase();

export function googleStore({ id, credentials, legacyGid = 0, auth = new GoogleAuth({
  credentials, scopes: ['https://www.googleapis.com/auth/spreadsheets'],
}) }) {
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}`;
  let ready;
  let legacyTitle;

  async function request(path, method = 'GET', data) {
    const client = await auth.getClient();
    const response = await client.request({ url: `${base}${path}`, method, data, timeout: 8000, retry: false });
    return response.data;
  }
  const values = async a1 => (await request(`/values/${encodeURIComponent(a1)}?valueRenderOption=UNFORMATTED_VALUE`)).values ?? [];
  const write = (a1, row) => request(`/values/${encodeURIComponent(a1)}?valueInputOption=RAW`, 'PUT', {
    values: [row],
  });
  const metadata = () => request('?fields=sheets(properties(sheetId,title))');
  const batch = requests => request(':batchUpdate', 'POST', { requests });
  const withLock = sheetMutex({ batch, metadata, values });
  const header = schema => `${sheetName(schema.title)}!A1:${lastColumn(schema)}1`;

  async function setup(locked = false) {
    const data = await metadata();
    const sheets = data.sheets.map(sheet => sheet.properties);
    const schemas = [registrations, payments];
    legacyTitle = sheets.find(sheet => sheet.sheetId === legacyGid && !schemas.some(schema => sheet.title === schema.title))?.title;
    const missing = [], needsHeader = [];
    for (const schema of schemas) {
      if (!sheets.some(sheet => sheet.title === schema.title)) {
        missing.push(schema);
        needsHeader.push(schema);
        continue;
      }
      const [current] = await values(header(schema));
      if (!current) needsHeader.push(schema);
      else if (schema.columns.some((column, i) => normalized(current[i]) !== normalized(column))) {
        throw new Error(`Unexpected columns in ${schema.title}`);
      }
    }
    if (!needsHeader.length) return;
    if (!locked) return withLock(() => setup(true));
    if (missing.length) {
      await batch(missing.map(({ title, columns }) => ({ addSheet: {
          properties: { title, gridProperties: { rowCount: 5000, columnCount: columns.length, frozenRowCount: 1 } },
      } })));
    }
    for (const schema of needsHeader) await write(header(schema), schema.columns);
  }

  const ensure = () => ready ??= setup().catch(error => { ready = undefined; throw error; });
  async function rows(schema) {
    await ensure();
    const [, ...data] = await values(range(schema));
    return data.map((row, i) => ({
      rowNumber: i + 2,
      ...Object.fromEntries(schema.columns.map((column, index) => [column, row[index] ?? ''])),
    }));
  }

  async function save(schema, record, existingRows, key) {
    const matching = existingRows.find(item => item[key] === record[key]);
    const rowNumber = matching?.rowNumber ?? existingRows.length + 2;
    await write(`${sheetName(schema.title)}!A${rowNumber}:${lastColumn(schema)}${rowNumber}`, schema.columns.map(column => record[column] ?? ''));
    return record;
  }

  return {
    async withMutation(fn) { await ensure(); return withLock(fn); },
    async registration(email) {
      const { rowNumber, ...record } = (await rows(registrations)).find(item => normalized(item.email) === email) ?? {};
      return rowNumber ? record : null;
    },
    async eligible(email) {
      if (await this.registration(email)) return true;
      if (!legacyTitle) return false;
      const tab = sheetName(legacyTitle);
      const [headers] = await values(`${tab}!A1:Z1`);
      const column = headers?.findIndex(header => ['email', 'emailaddress', 'emailrequired', 'emailaddressrequired', 'youremail', 'youremailaddress'].includes(normalized(header).replace(/[^a-z]/g, ''))) ?? -1;
      if (column < 0) return false;
      const letter = String.fromCharCode(65 + column);
      const data = await values(`${tab}!${letter}2:${letter}`);
      return data.some(row => normalized(row[0]) === email);
    },
    async saveRegistration(record) {
      const data = await rows(registrations);
      const existing = data.find(item => normalized(item.email) === record.email);
      if (existing) return existing;
      return save(registrations, record, data, 'email');
    },
    async getPayments(email) {
      return (await rows(payments)).filter(item => item.email === email);
    },
    async getPayment(reference) {
      return (await rows(payments)).find(item => item.reference === reference) ?? null;
    },
    async savePayment(record) {
      return save(payments, record, await rows(payments), 'reference');
    },
  };
}

export function memoryStore(legacy = []) {
  const people = new Map(), ledger = new Map();
  return {
    async registration(email) { return people.get(email) ?? null; },
    async eligible(email) { return people.has(email) || legacy.includes(email); },
    async saveRegistration(record) { if (!people.has(record.email)) people.set(record.email, record); return people.get(record.email); },
    async getPayments(email) { return [...ledger.values()].filter(item => item.email === email); },
    async getPayment(reference) { return ledger.get(reference) ?? null; },
    async savePayment(record) { ledger.set(record.reference, record); return record; },
  };
}
