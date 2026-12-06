
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initials, pickSource, size, groupLayout } from '../src/avatar.mjs';

test('英文取首字母', () => {
  assert.equal(initials('John Smith'), 'JS');
});
test('中文取最后一个字', () => {
  assert.equal(initials('张三'), '张三');
});
test('空名返回问号', () => {
  assert.equal(initials(''), '?');
});
test('优先用主图', () => {
  assert.equal(pickSource({ url: 'a.png', name: 'x' }).value, 'a.png');
});
test('主图失败用备用图', () => {
  assert.equal(pickSource({ url: 'a.png', urlFailed: true, fallbackUrl: 'b.png' }).value, 'b.png');
});
test('都失败用首字母', () => {
  assert.equal(pickSource({ urlFailed: true, fallbackFailed: true, name: 'Ann Lee' }).kind, 'initials');
});
test('预设尺寸', () => {
  assert.equal(size('md'), 40);
});
test('未知尺寸报错', () => {
  assert.equal(size('huge').error, 'unknown_size');
});
test('组头像总宽按叠放算', () => {
  assert.ok(groupLayout(3, 40).width < 120);
});
test('单个头像无叠加', () => {
  assert.equal(groupLayout(1, 40).width, 40);
});
