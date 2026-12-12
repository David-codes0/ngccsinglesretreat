import assert from 'node:assert/strict';
import test from 'node:test';
import { googleStore } from '../server/sheets.js';

test('Sheets adapter creates separate tabs, reads the legacy email column, and writes exact raw row ranges', async () => {
  const tabs = [{ properties: { sheetId: 0, title: "Organizer's list" } }];
  const data = new Map([
    ["'Organizer''s list'!A1:Z1", [['Name', 'Email Address']]],
    ["'Organizer''s list'!B2:B", [[' OLD@EXAMPLE.COM ']]],
  ]);
  const writes = [];
  const auth = {
    async getClient() {
      return {
        async request({ url, method, data: body }) {
          const parsed = new URL(url);
          const path = parsed.pathname;
          if (path.endsWith(':batchUpdate')) {
            assert.equal(method, 'POST');
            for (const request of body.requests) {
              if (request.addSheet) tabs.push({ properties: request.addSheet.properties });
              if (request.deleteSheet) {
                const index = tabs.findIndex(tab => tab.properties.sheetId === request.deleteSheet.sheetId);
                assert.notEqual(index, -1);
                tabs.splice(index, 1);
              }
            }
            return { data: {} };
          }
          if (path.endsWith('/sheet-id')) {
            assert.equal(parsed.searchParams.get('fields'), 'sheets(properties(sheetId,title))');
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
  const store = googleStore({ id: 'sheet-id', auth });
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
  assert.deepEqual(writes, [
    "'Retreat 2027 - Registrations'!A1:G1",
    "'Retreat 2027 - Payments'!A1:H1",
    "'Retreat 2027 - Registrations'!A2:G2",
    "'Retreat 2027 - Payments'!A2:H2",
    "'Retreat 2027 - Payments'!A2:H2",
  ]);
});
