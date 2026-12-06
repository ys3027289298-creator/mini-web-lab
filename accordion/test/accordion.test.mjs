
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toggle, aria, persist, restore } from '../src/accordion.mjs';

test('展开一项', () => {
  assert.deepEqual(toggle({ open: [] }, 'a').open, ['a']);
});
test('再点收起', () => {
  assert.deepEqual(toggle({ open: ['a'] }, 'a').open, []);
});
test('单开模式只留一个', () => {
  assert.deepEqual(toggle({ open: ['a'] }, 'b', { mode: 'single' }).open, ['b']);
});
test('多开模式保留其他', () => {
  assert.deepEqual(toggle({ open: ['a'] }, 'b', { mode: 'multi' }).open.sort(), ['a', 'b']);
});
test('展开时 aria-expanded 为 true', () => {
  assert.equal(aria('a', ['a'])['aria-expanded'], 'true');
});
test('收起时 hidden', () => {
  assert.equal(aria('a', [])['hidden'], true);
});
test('aria-controls 指向面板', () => {
  assert.equal(aria('a', [])['aria-controls'], 'panel-a');
});
test('持久化写入', () => {
  const m = new Map();
  persist({ open: ['a'] }, { set: (k, v) => m.set(k, v) });
  assert.ok(m.get('accordion').includes('a'));
});
test('恢复展开状态', () => {
  const m = new Map([['accordion', JSON.stringify({ open: ['a'], mode: 'single' })]]);
  assert.deepEqual(restore({ get: (k) => m.get(k) }).open, ['a']);
});
test('无记录返回空', () => {
  assert.deepEqual(restore({ get: () => null }).open, []);
});
test('脏数据不崩', () => {
  assert.deepEqual(restore({ get: () => '{bad' }).open, []);
});
