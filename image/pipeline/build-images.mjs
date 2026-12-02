#!/usr/bin/env node
// 实测构建脚本：用 ffmpeg 真实生成/转码两种格式策略的产物，
// 量「构建耗时」与「首屏传输量」，按这两项排序选出格式协商策略。
//
// 用法：node build-images.mjs --out <产物目录> [--src <共享源图目录>]
// 源图在 --src 中只生成一次、多次构建共享，保证两次重放输入完全一致。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  sizeTiers, selectImage, rankStrategies, aspectBox, buildPreloadLink,
  QUALITY_BY_CONTENT,
} from '../src/image.mjs';

const FFMPEG = 'ffmpeg';
const FFPROBE = 'ffprobe';

// 归一化质量 -> ffmpeg qscale:v（2 最好 ~ 31 最差）
function jpegQscale(q) {
  return Math.max(2, Math.min(31, Math.round(2 + ((100 - q) / 100) * 29.4)));
}
// 归一化质量 -> libaom CRF（18 最好 ~ 63 最差，标尺相反）
function avifCrf(q) {
  return Math.max(18, Math.min(63, Math.round(63 - 0.3 * q)));
}

// 确定性合成源图：lavfi 滤镜无随机种子依赖，同一 ffmpeg 版本逐帧可复现。
// photo 用 mandelbrot 动态纹理+噪声+暗角，复杂度接近真实照片，避免简单纯色图把 avif 压得失真偏小。
const SOURCES = [
  {
    name: 'hero-photo', contentType: 'photo', width: 1920, height: 1080,
    lavfi: 'mandelbrot=size=1920x1080:rate=1',
    vf: 'noise=alls=20:allf=t+u,vignette=PI/4,hue=h=20,eq=contrast=1.1:saturation=1.2',
  },
  {
    name: 'chart', contentType: 'graphic', width: 1600, height: 1200,
    lavfi: 'testsrc2=size=1600x1200:rate=1',
    vf: 'noise=alls=6:allf=t',
  },
];

const REQUEST_MATRIX = [
  { id: 'hero-mobile-avif', displayWidth: 375, dpr: 2, acceptHeader: 'image/avif,image/webp,*/*;q=0.8', contentType: 'photo', hero: true },
  { id: 'hero-mobile-webp', displayWidth: 375, dpr: 2, acceptHeader: 'image/webp,image/apng,*/*;q=0.8', contentType: 'photo', hero: true },
  { id: 'hero-desktop-avif', displayWidth: 1200, dpr: 1, acceptHeader: 'image/avif,image/webp,*/*;q=0.8', contentType: 'photo', hero: true },
  { id: 'hero-legacy-jpeg', displayWidth: 375, dpr: 2, acceptHeader: 'image/jpeg,*/*;q=0.8', contentType: 'photo', hero: true },
  { id: 'chart-mobile-avif', displayWidth: 375, dpr: 2, acceptHeader: 'image/avif,image/webp,*/*;q=0.8', contentType: 'graphic' },
  { id: 'chart-desktop-webp', displayWidth: 900, dpr: 1, acceptHeader: 'image/webp,*/*;q=0.8', contentType: 'graphic' },
];

function run(cmd, args) {
  execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
}

function probeSize(file) {
  const out = execFileSync(FFPROBE, [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file,
  ]).toString().trim();
  const [width, height] = out.split(',').map(Number);
  return { width, height };
}

function hashFile(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function ensureSources(srcDir) {
  mkdirSync(srcDir, { recursive: true });
  for (const s of SOURCES) {
    const file = join(srcDir, `${s.name}.jpg`);
    if (existsSync(file)) continue;
    const args = ['-y', '-f', 'lavfi', '-i', s.lavfi];
    if (s.vf) args.push('-vf', s.vf);
    args.push('-frames:v', '1', '-q:v', '3', file);
    run(FFMPEG, args);
  }
}

function encodeOne({ src, outFile, width, format, contentType }) {
  mkdirSync(dirname(outFile), { recursive: true });
  const q = QUALITY_BY_CONTENT[contentType][format];
  const args = ['-y', '-i', src, '-vf', `scale=${width}:-2`, '-frames:v', '1'];
  if (format === 'jpeg') {
    args.push('-q:v', String(jpegQscale(q)), outFile);
  } else if (format === 'webp') {
    args.push('-c:v', 'libwebp', '-quality', String(q), '-compression_level', '6', outFile);
  } else if (format === 'avif') {
    args.push('-c:v', 'libaom-av1', '-still-picture', '1', '-crf', String(avifCrf(q)), '-cpu-used', '4', outFile);
  }
  run(FFMPEG, args);
}

const STRATEGIES = [
  // 单格式 webp：构建简单；另保留 jpg 回退给完全不支持 webp 的老设备
  { name: 'webp-only', formats: ['webp'], fallback: 'jpeg' },
  // 多格式并存：按 Accept 头协商 avif/webp/jpeg，多份产物、构建更慢
  { name: 'multi-format', formats: ['avif', 'webp', 'jpeg'] },
];

function build() {
  const outArg = process.argv.indexOf('--out');
  const srcArg = process.argv.indexOf('--src');
  if (outArg < 0) throw new Error('需要 --out <产物目录>');
  const outDir = process.argv[outArg + 1];
  const srcDir = srcArg > 0 ? process.argv[srcArg + 1] : join(outDir, 'src');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  ensureSources(srcDir);

  const tiers = sizeTiers();
  const sources = SOURCES.map((s) => {
    const file = join(srcDir, `${s.name}.jpg`);
    const natural = probeSize(file);
    return { ...s, file, natural, box: aspectBox(natural.width, natural.height) };
  });

  // 选片矩阵：纯函数决策，重放必须逐字节一致
  const selections = REQUEST_MATRIX.map((r) => ({ id: r.id, hero: !!r.hero, ...selectImage(r) }));

  const strategyReports = [];
  for (const st of STRATEGIES) {
    const stDir = join(outDir, st.name);
    const producedFormats = st.fallback ? [...st.formats, st.fallback] : st.formats;
    const start = process.hrtime.bigint();
    const outputs = [];
    for (const src of sources) {
      for (const width of tiers) {
        for (const format of producedFormats) {
          const file = join(stDir, `${src.name}.${width}w.${format === 'jpeg' ? 'jpg' : format}`);
          encodeOne({ src: src.file, outFile: file, width, format, contentType: src.contentType });
          outputs.push({ file: relative(outDir, file), bytes: Buffer.byteLength(readFileSync(file)) });
        }
      }
    }
    const buildMs = Number(process.hrtime.bigint() - start) / 1e6;

    // 首屏传输量：首屏大图在视口内，按各设备能力协商出的实际文件计。
    // 单格式策略没有协商到的格式时，回落到该策略实际产出的格式。
    const heroPick = (acceptHeader) =>
      selectImage({ displayWidth: 375, dpr: 2, acceptHeader, contentType: 'photo' });
    const heroBytesFor = (acceptHeader) => {
      const pick = heroPick(acceptHeader);
      const format = producedFormats.includes(pick.format)
        ? pick.format
        : (st.fallback ?? st.formats[0]);
      const ext = format === 'jpeg' ? 'jpg' : format;
      const found = outputs.find((o) => o.file.endsWith(`hero-photo.${pick.width}w.${ext}`));
      return found ? found.bytes : null;
    };
    strategyReports.push({
      name: st.name,
      formats: producedFormats,
      encodingCount: outputs.length,
      buildMs: Math.round(buildMs * 10) / 10,
      heroBytesAvifClient: heroBytesFor('image/avif,image/webp,*/*;q=0.8'),
      heroBytesWebpClient: heroBytesFor('image/webp,*/*;q=0.8'),
      heroBytesLegacyClient: heroBytesFor('image/jpeg,*/*;q=0.8'),
      outputs: outputs.sort((a, b) => a.file.localeCompare(b.file)),
    });
  }

  // 排序键：首屏传输量（以 avif 能力客户端为基准），再构建耗时。
  // 无产物（null）视为不可选，排末尾而不是当 0。
  const ranking = rankStrategies(
    strategyReports
      .filter((m) => m.heroBytesAvifClient != null)
      .map((m) => ({ name: m.name, heroBytes: m.heroBytesAvifClient, buildMs: m.buildMs })),
  ).map((m) => m.name);

  // 确定性产物清单：路径排序后取哈希
  const manifest = {};
  for (const st of STRATEGIES) {
    const producedFormats = st.fallback ? [...st.formats, st.fallback] : st.formats;
    for (const s of sources) {
      for (const width of tiers) {
        for (const format of producedFormats) {
          const ext = format === 'jpeg' ? 'jpg' : format;
          const rel = `${st.name}/${s.name}.${width}w.${ext}`;
          manifest[rel] = hashFile(join(outDir, rel));
        }
      }
    }
  }
  const manifestHash = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');

  const report = {
    tiers,
    sources: sources.map(({ name, contentType, natural, box }) => ({ name, contentType, natural, box })),
    qualityTables: QUALITY_BY_CONTENT,
    selections,
    strategies: strategyReports,
    ranking,
    manifestHash,
  };
  writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(outDir, 'choices.jsonl'), `${selections.map((s) => JSON.stringify(s)).join('\n')}\n`);
  writeFileSync(join(outDir, 'timing.json'), `${JSON.stringify(
    strategyReports.map(({ name, buildMs, encodingCount }) => ({ name, buildMs, encodingCount })), null, 2,
  )}\n`);
  writeFileSync(join(outDir, 'demo.html'), demoHtml(report));
  return report;
}

function demoHtml(report) {
  const srcset = (stem, format) =>
    report.tiers.map((w) => `./multi-format/${stem}.${w}w.${format === 'jpeg' ? 'jpg' : format} ${w}w`).join(', ');
  const hero = report.sources.find((s) => s.name === 'hero-photo');
  const preload = buildPreloadLink({
    type: 'image/avif',
    imagesrcset: srcset('hero-photo', 'avif'),
  });
  return `<!doctype html>
<meta charset="utf-8">
<title>图片优化产物示例（生成文件，勿手改）</title>
<!-- 首屏大图：preload + fetchpriority=high，不使用 loading=lazy -->
${preload}
<style>
  img { max-width: 100%; height: auto; }
  .hero { aspect-ratio: ${hero.box.width}/${hero.box.height}; }
</style>

<!-- 首屏：宽高比占位来自原始尺寸 ${hero.natural.width}x${hero.natural.height}，加载不撑布局（CLS=0） -->
<picture class="hero">
  <source type="image/avif" srcset="${srcset('hero-photo', 'avif')}" sizes="100vw">
  <source type="image/webp" srcset="${srcset('hero-photo', 'webp')}" sizes="100vw">
  <img src="./multi-format/hero-photo.1440w.jpg" srcset="${srcset('hero-photo', 'jpeg')}"
       width="${hero.natural.width}" height="${hero.natural.height}"
       alt="首屏大图" fetchpriority="high">
</picture>

<!-- 屏外图：懒加载，rootMargin 阈值 150px（RTT 100ms × 滚动 1500px/s） -->
<picture>
  <source type="image/avif" srcset="${srcset('chart', 'avif')}" sizes="100vw">
  <source type="image/webp" srcset="${srcset('chart', 'webp')}" sizes="100vw">
  <img src="./multi-format/chart.1440w.jpg" srcset="${srcset('chart', 'jpeg')}"
       width="1600" height="1200" alt="屏外图表" loading="lazy" decoding="async">
</picture>
`;
}

const report = build();
console.log(JSON.stringify({
  ranking: report.ranking,
  manifestHash: report.manifestHash,
  hero: report.strategies.map((s) => ({
    name: s.name,
    buildMs: s.buildMs,
    avifClient: s.heroBytesAvifClient,
    webpClient: s.heroBytesWebpClient,
    legacyClient: s.heroBytesLegacyClient,
  })),
}, null, 2));
