import assert from 'node:assert/strict';
import test from 'node:test';
import { sheetMutex } from '../server/sheets-lock.js';

function fakeSheet() {
  let current;
  const invalid = () => Object.assign(new Error('Invalid batch'), { status: 400 });
  return {
    current: () => current,
    async metadata() { return { sheets: current ? [{ properties: current }] : [] }; },
    async values() { return current ? [[current.timestamp]] : []; },
    async batch(requests) {
      let updated = current;
      for (const request of requests) {
        if (request.deleteSheet) {
          if (updated?.sheetId !== request.deleteSheet.sheetId) throw invalid();
          updated = undefined;
        } else if (request.addSheet) {
          if (updated) throw invalid();
          updated = request.addSheet.properties;
        } else if (request.updateCells) {
          updated = { ...updated, timestamp: request.updateCells.rows[0].values[0].userEnteredValue.numberValue };
        }
      }
      current = updated;
    },
  };
}

test('independent function instances serialize mutations in the same spreadsheet', async () => {
  const sheet = fakeSheet();
  const first = sheetMutex(sheet);
  let finish;
  const wait = new Promise(resolve => { finish = resolve; });
  let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const events = [];
  const a = first(async () => { events.push('first'); entered(); await wait; events.push('first done'); });
  await ready;
  const second = sheetMutex(sheet, { pause: async () => { finish(); await a; } });
  await second(() => { events.push('second'); });
  assert.deepEqual(events, ['first', 'first done', 'second']);
  assert.equal(sheet.current(), undefined);
});

test('an expired or failing mutation cannot leave a permanent write lock', async () => {
  const sheet = fakeSheet();
  let time = 0;
  const lock = sheetMutex(sheet, { now: () => time, pause: async () => {} });
  await sheet.batch([
    { addSheet: { properties: { title: '_Well 2027 Write Lock', sheetId: 7 } } },
    { updateCells: { rows: [{ values: [{ userEnteredValue: { numberValue: time } }] }] } },
  ]);
  await assert.rejects(lock(() => assert.fail('active lease was ignored')), /busy/);
  time = 120_001;
  await assert.rejects(lock(() => { throw new Error('test mutation failed'); }), /test mutation failed/);
  assert.equal(sheet.current(), undefined);
  assert.equal(await lock(() => 'wrote'), 'wrote');
});
