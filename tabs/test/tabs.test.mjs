
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activate, needLoad, destroy, navigate } from '../src/tabs.mjs';

const tabs = [{ id: 'a', loaded: true }, { id: 'b', loaded: false }];
test('切换后只有一个激活', () => {
  assert.equal(activate(tabs, 'b').filter((t) => t.active).length, 1);
});
test('切到的页标记已加载', () => {
  assert.equal(activate(tabs, 'b')[1].loaded, true);
});
test('保留缓存时旧页仍然加载着', () => {
  assert.equal(activate(tabs, 'b')[0].loaded, true);
});
test('不保留缓存时旧页被卸载', () => {
  assert.equal(activate(tabs, 'b', { keepAlive: false })[0].loaded, false);
});
test('激活且未加载才需要加载', () => {
  assert.equal(needLoad({ active: true, loaded: false }).load, true);
});
test('已加载不重复加载', () => {
  assert.equal(needLoad({ active: true, loaded: true }).load, false);
});
test('未激活不加载', () => {
  assert.equal(needLoad({ active: false, loaded: false }).load, false);
});
test('销毁后清空状态', () => {
  assert.equal(destroy([{ id: 'a', loaded: true, state: 1 }], 'a')[0].state, null);
});
test('右箭头到下一个', () => {
  assert.equal(navigate(tabs, 'a', 'ArrowRight'), 1);
});
test('左箭头循环到末尾', () => {
  assert.equal(navigate(tabs, 'a', 'ArrowLeft'), 1);
});
test('Home 到第一个', () => {
  assert.equal(navigate(tabs, 'b', 'Home'), 0);
});
test('End 到最后一个', () => {
  assert.equal(navigate(tabs, 'a', 'End'), 1);
});
