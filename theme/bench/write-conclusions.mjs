#!/usr/bin/env node
// 把 buildReport() 的结果写成 theme/conclusions.json（供审查/对比用）。
// node theme/bench/write-conclusions.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildReport } from '../src/scenario.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.resolve(here, '../conclusions.json');
const report = buildReport();
writeFileSync(target, JSON.stringify(report, null, 2) + '\n');
console.log(`wrote ${target}`);
