
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, truncate, clickable, structured } from '../src/breadcrumb.mjs';

test('按路径拆分', () => {
  assert.equal(build('/a/b/c', {}).length, 3);
});
test('用标题替换路径片段', () => {
  assert.equal(build('/a', { a: '首页' })[0].title, '首页');
});
test('没有标题用原片段', () => {
  assert.equal(build('/a', {})[0].title, 'a');
});
test('末项标记 isLast', () => {
  assert.equal(build('/a/b', {})[1].isLast, true);
});
test('累进路径正确', () => {
  assert.equal(build('/a/b', {})[1].path, '/a/b');
});
test('层级不深不截断', () => {
  assert.equal(truncate(build('/a/b', {}), { max: 4 }).length, 2);
});
test('层级太深截断', () => {
  assert.equal(truncate(build('/a/b/c/d/e', {}), { max: 4 }).length, 4);
});
test('截断后有省略号', () => {
  assert.ok(truncate(build('/a/b/c/d/e', {}), { max: 4 }).some((i) => i.ellipsis));
});
test('末项不可点', () => {
  assert.equal(clickable(build('/a/b', {})[1]), false);
});
test('中间项可点', () => {
  assert.equal(clickable(build('/a/b', {})[0]), true);
});
test('结构化数据带位置', () => {
  assert.equal(structured(build('/a/b', {}))[0].position, 1);
});
