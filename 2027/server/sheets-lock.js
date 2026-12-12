import { randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const title = '_Well 2027 Write Lock';
const leaseMs = 120_000; // Longer than the 45-second Vercel invocation limit.
const status = error => Number(error.response?.status ?? error.status ?? error.code);
const remove = sheetId => ({ deleteSheet: { sheetId } });

// Adding a sheet of the same name fails atomically. Use a unique sheet ID to
// ensure releasing or replacing a lease cannot delete a newer worker's lock.
export function sheetMutex({ batch, metadata, values }, { now = Date.now, pause = delay } = {}) {
  async function take(id, previous) {
    const requests = [
      { addSheet: { properties: {
        sheetId: id, title, hidden: true, gridProperties: { rowCount: 1, columnCount: 1 },
      } } },
      { updateCells: {
        start: { sheetId: id, rowIndex: 0, columnIndex: 0 },
        rows: [{ values: [{ userEnteredValue: { numberValue: now() } }] }],
        fields: 'userEnteredValue',
      } },
    ];
    if (previous !== undefined) requests.unshift(remove(previous));
    try {
      await batch(requests);
      return true;
    } catch (error) {
      if (status(error) !== 400) throw error;
      return false;
    }
  }

  return async function withLock(fn) {
    const id = randomInt(1, 2_147_483_647);
    for (let attempt = 0; attempt < 4; attempt++) {
      let acquired = await take(id);
      if (!acquired) {
        const owner = (await metadata()).sheets.find(sheet => sheet.properties.title === title)?.properties.sheetId;
        if (owner !== undefined) {
          let timestamp;
          try { [[timestamp] = []] = await values(`'${title}'!A1`); }
          catch (error) { if (status(error) !== 400) throw error; }
          if (typeof timestamp === 'number' && now() - timestamp > leaseMs) acquired = await take(id, owner);
        }
      }
      if (acquired) {
        try { return await fn(); }
        finally {
          // A failed cleanup leaves an expiring lease, not an unsafe unlocked write.
          try { await batch([remove(id)]); }
          catch { console.error('Retreat spreadsheet lease cleanup failed.'); }
        }
      }
      if (attempt < 3) await pause((250 << attempt) + randomInt(0, 100));
    }
    throw new Error('Retreat spreadsheet is busy. Please retry.');
  };
}
