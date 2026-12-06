#!/usr/bin/env node
// theme/bench/theme-audit.mjs —— 主题治理三个结论的可复现报告 + 硬断言。
//
// 运行：node theme/bench/theme-audit.mjs（退出码 0 = 全部检查通过）
// 所有数字由 src/style-audit.mjs 与 src/theme.mjs 当场算出，报告可整份对照。

import {
  REPORT, COVERAGE, CONTRAST, CHECK_TIMING, COST, CONCLUSIONS,
  determinismReport, toleranceBand,
} from '../src/scenario.mjs';

const out = [];
const line = (s = '') => out.push(s);
const check = (name, cond) => {
  if (!cond) {
    console.error(`FAIL ${name}`);
    process.exitCode = 1;
  }
  return cond;
};

line('theme audit — token coverage / contrast / check timing');
line('');

// 结论 1
line(`[coverage] before=${REPORT.before.light.coverage.ratio.toFixed(2)} `
  + `(${REPORT.before.light.coverage.tokenized}/${REPORT.before.light.coverage.total}) `
  + `consolidated=${REPORT.consolidated.light.coverage.ratio.toFixed(2)} `
  + `final=${REPORT.final.light.coverage.ratio.toFixed(2)} gate=${COVERAGE.gate}`);
check('coverage before below gate', REPORT.before.light.coverage.ratio < COVERAGE.gate);
check('coverage consolidated is 1', REPORT.consolidated.light.coverage.ratio === 1);
check('coverage final is 1', REPORT.final.light.coverage.ratio === 1);

// 结论 2
line(`[contrast] before L/D fail=${CONTRAST.before.light.failureCount}/${CONTRAST.before.dark.failureCount}`
  + ` consolidated L/D fail=${CONTRAST.consolidated.light.failureCount}/${CONTRAST.consolidated.dark.failureCount}`
  + ` final L/D fail=${CONTRAST.final.light.failureCount}/${CONTRAST.final.dark.failureCount}`
  + ` threshold=${CONCLUSIONS[1].value}:${CONCLUSIONS[1].largeValue}@${CONCLUSIONS[1].breakpointPx}px`);
check('before light clean', CONTRAST.before.light.failureCount === 0);
check('before dark fails (hardcoded not following theme)', CONTRAST.before.dark.failureCount === 7);
check('consolidated light regressions', CONTRAST.consolidated.light.failureCount === 3);
check('consolidated dark clean', CONTRAST.consolidated.dark.failureCount === 0);
check('final light clean', CONTRAST.final.light.failureCount === 0);
check('final dark clean', CONTRAST.final.dark.failureCount === 0);
for (const c of REPORT.final.light.contrast.checks) {
  check(`final light ${c.selector} >= ${c.required}`, c.ratio >= c.required);
}
for (const c of REPORT.final.dark.contrast.checks) {
  check(`final dark ${c.selector} >= ${c.required}`, c.ratio >= c.required);
}

// 结论 3
line(`[timing] when=${CHECK_TIMING.when} runtimeChecks=${CHECK_TIMING.runtimeChecks} `
  + `checksPerBuild=${CHECK_TIMING.checksPerBuild} distinctPairs=${CHECK_TIMING.pairCount}`);
check('timing is build', CHECK_TIMING.when === 'build');
check('zero runtime checks', CHECK_TIMING.runtimeChecks === 0);
check('pair count positive', CHECK_TIMING.pairCount > 0);

// 容差带
for (const c of CONCLUSIONS) {
  line(`[tolerance] ${c.id}: value=${c.value} band=[${c.band.map((x) => Number(x.toFixed(3))).join(', ')}] relativeError=${c.relativeError}`);
  check(`${c.id} relative error <= 20%`, c.relativeError <= 0.2);
}

// 成本对照
line(`[cost] consistency A=${COST.options[0].consistencyCost} B=${COST.options[1].consistencyCost}; `
  + `first-change A=${COST.totals.firstChange.A} B=${COST.totals.firstChange.B}; `
  + `${COST.totals.horizon.changes}-change A=${COST.totals.horizon.A} B=${COST.totals.horizon.B}; `
  + `recommended=${COST.ranking.recommended}`);
check('cost model recommends all-token', COST.ranking.recommended === 'all-token-plus-build-check');

// 确定性
const d = determinismReport();
line(`[determinism] same-rendered-styles=${d.sameTableTwice} stableLight=${d.stableLight} stableDark=${d.stableDark} cycle=${d.cycle.join('->')}`);
check('deterministic render', d.sameTableTwice && d.stableLight && d.stableDark);

// 三个数再算一遍：直接从 REPORT 重算，防止常量漂移
const reCoverage = REPORT.final.light.coverage.tokenized / REPORT.final.light.coverage.total;
check('coverage recomputed matches', Math.abs(reCoverage - CONCLUSIONS[0].value) < 1e-12);
const tb = toleranceBand(4.5);
check('threshold band contains 4.5', 4.5 >= tb[0] && 4.5 <= tb[1]);
check('pair band contains pair count', CHECK_TIMING.pairCount >= toleranceBand(CHECK_TIMING.pairCount)[0]
  && CHECK_TIMING.pairCount <= toleranceBand(CHECK_TIMING.pairCount)[1]);

console.log(out.join('\n'));
