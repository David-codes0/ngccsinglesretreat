import assert from 'node:assert/strict';
import test from 'node:test';
import { groupLink } from '../server/configured-app.js';

test('WhatsApp link accepts group invites and wa.me chats, and ignores anything else', t => {
  t.mock.method(console, 'error', () => {});
  assert.equal(groupLink('https://chat.whatsapp.com/AbC123xyz'), 'https://chat.whatsapp.com/AbC123xyz');
  assert.equal(groupLink(' "https://chat.whatsapp.com/AbC?mode=ems" '), 'https://chat.whatsapp.com/AbC?mode=ems');
  assert.equal(groupLink('https://wa.me/2348173425402'), 'https://wa.me/2348173425402');
  assert.equal(groupLink('wa.me/+2348173425402?text=Paid'), 'https://wa.me/2348173425402?text=Paid');
  assert.equal(groupLink('https://wa.me/message/ABC123'), 'https://wa.me/message/ABC123');
  for (const bad of ['https://wa.me/abc', 'https://evil.example/wa.me/123', 'javascript:alert(1)', 'not a link']) {
    assert.equal(groupLink(bad), undefined);
  }
});
