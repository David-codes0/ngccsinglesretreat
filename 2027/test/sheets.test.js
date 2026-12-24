import assert from 'node:assert/strict';
import test from 'node:test';
import { googleStore } from '../server/sheets.js';

function fakeSheets(tabs, data, writes) {
  return {
    async getClient() {
      return {
        async request({ url, method, data: body }) {
          const parsed = new URL(url);
          const path = parsed.pathname;
          if (path.endsWith(':batchUpdate')) {
            assert.equal(method, 'POST');
            for (const request of body.requests) {
              if (request.addSheet) tabs.push({ properties: request.addSheet.properties });
              if (request.updateSheetProperties) {
                const { sheetId, gridProperties } = request.updateSheetProperties.properties;
                Object.assign(tabs.find(tab => tab.properties.sheetId === sheetId).properties.gridProperties, gridProperties);
              }
              if (request.deleteSheet) {
                const index = tabs.findIndex(tab => tab.properties.sheetId === request.deleteSheet.sheetId);
                assert.notEqual(index, -1);
                tabs.splice(index, 1);
              }
            }
            return { data: {} };
          }
          if (path.endsWith('/sheet-id')) {
            assert.equal(parsed.searchParams.get('fields'), 'sheets(properties(sheetId,title,gridProperties(columnCount)))');
            return { data: { sheets: tabs } };
          }
          const a1 = decodeURIComponent(path.split('/values/')[1]);
          if (method === 'PUT') {
            assert.equal(parsed.searchParams.get('valueInputOption'), 'RAW');
            writes.push(a1);
            data.set(a1, body.values);
            const rowRange = a1.match(/^(.*?)!A(\d+):([A-Z])\2$/);
            assert.ok(rowRange);
            const [, tab, rowNumber, lastColumn] = rowRange;
            assert.equal(lastColumn.charCodeAt(0) - 64, body.values[0].length);
            const complete = `${tab}!A:${lastColumn}`;
            const rows = data.get(complete) || [];
            rows[Number(rowNumber) - 1] = body.values[0];
            data.set(complete, rows);
          }
          return { data: { values: data.get(a1) || [] } };
        },
      };
    },
  };
}

test('Sheets adapter creates separate tabs, reads the legacy email column, and writes exact raw row ranges', async () => {
  const tabs = [{ properties: { sheetId: 0, title: "Organizer's list" } }];
  const data = new Map([
    ["'Organizer''s list'!A1:Z1", [['Name', 'Email Address']]],
    ["'Organizer''s list'!B2:B", [[' OLD@EXAMPLE.COM ']]],
  ]);
  const writes = [];
  const store = googleStore({ id: 'sheet-id', auth: fakeSheets(tabs, data, writes) });
  assert.equal(await store.eligible('old@example.com'), true);
  assert.equal(await store.eligible('unknown@example.com'), false);
  const newPerson = { email: 'new@example.com', name: '=2+2', whatsapp: '08125550111' };
  await store.saveRegistration(newPerson);
  await store.saveRegistration({ ...newPerson, name: 'No overwrite' });
  assert.equal((await store.registration(newPerson.email)).name, '=2+2');
  assert.equal((await store.registration(newPerson.email)).whatsapp, '08125550111');
  const intent = { reference: 'ref', email: newPerson.email, mode: 'full', status: 'pending', amountKobo: 2500000 };
  await store.savePayment(intent);
  await store.savePayment({ ...intent, status: 'success' });
  assert.equal((await store.getPayment('ref')).status, 'success');
  assert.equal((await store.getPayments(newPerson.email)).length, 1);
  assert.equal(await store.eligible(newPerson.email), true);
  await store.updateRegistration(newPerson.email, { amountPaid: 25000, balance: 0, paymentStatus: 'Fully paid' });
  const updated = await store.registration(newPerson.email);
  assert.equal(updated.name, '=2+2');
  assert.equal(updated.paymentStatus, 'Fully paid');
  assert.equal(await store.updateRegistration('missing@example.com', { balance: 0 }), null);
  assert.deepEqual(writes, [
    "'Retreat 2027 - Registrations'!A1:M1",
    "'Retreat 2027 - Payments'!A1:I1",
    "'Retreat 2027 - Registrations'!A2:M2",
    "'Retreat 2027 - Payments'!A2:I2",
    "'Retreat 2027 - Payments'!A2:I2",
    "'Retreat 2027 - Registrations'!A2:M2",
  ]);
});

test('Sheets adapter widens an older registrations tab and extends its header in place', async () => {
  const oldColumns = ['email', 'name', 'sex', 'relationship', 'whatsapp', 'membership', 'registeredAt'];
  const tabs = [
    { properties: { sheetId: 0, title: 'Sheet1', gridProperties: { columnCount: 26 } } },
    { properties: { sheetId: 11, title: 'Retreat 2027 - Registrations', gridProperties: { columnCount: 7 } } },
    { properties: { sheetId: 12, title: 'Retreat 2027 - Payments', gridProperties: { columnCount: 8 } } },
  ];
  const data = new Map([
    ["'Retreat 2027 - Registrations'!1:1", [oldColumns]],
    ["'Retreat 2027 - Payments'!1:1", [['reference', 'email', 'mode', 'amountKobo', 'status', 'checkoutUrl', 'createdAt', 'paidAt']]],
  ]);
  const writes = [];
  const store = googleStore({ id: 'sheet-id', auth: fakeSheets(tabs, data, writes) });
  await store.registration('nobody@example.com');
  assert.equal(tabs[1].properties.gridProperties.columnCount, 13);
  assert.equal(tabs[2].properties.gridProperties.columnCount, 9);
  assert.deepEqual(writes, ["'Retreat 2027 - Registrations'!A1:M1", "'Retreat 2027 - Payments'!A1:I1"]);
  assert.equal(data.get(writes[1])[0].at(-1), 'feeKobo');
  assert.deepEqual(data.get(writes[0])[0].slice(7), ['installmentCount', 'installmentsPaid', 'amountPaid', 'balance', 'paymentStatus', 'lastPaymentAt']);
});
