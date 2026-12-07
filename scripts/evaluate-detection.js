#!/usr/bin/env node
// @ts-check
/**
 * evaluate-detection.js
 *
 * Controlled evaluation of the visual comparison method.
 *
 * A baseline page is compared with copies that each contain ONE known change
 * (ground truth), plus identical controls that must not be flagged. For every
 * browser and case the script captures both screenshots, compares them with the
 * same settings as run-visual-diff.js, and reports:
 *   - detection accuracy, precision, recall and false-positive rate, per threshold
 *   - determinism: the diff range across repeated runs (controls must stay at 0%)
 *   - execution time: capture, diff and total, per comparison
 *
 * Usage:
 *   node scripts/evaluate-detection.js            all three browsers
 *   node scripts/evaluate-detection.js chrome     one browser (chrome | edge | safari)
 *
 * Output: evaluation/results/  (summary.md, metrics.csv, results.csv, summary.json)
 *         evaluation/fixtures/ (the baseline and every variant HTML, for inspection)
 */

const { chromium, webkit } = require('@playwright/test');
const { PNG }    = require('pngjs');
const pixelmatch = require('pixelmatch');
const fs   = require('fs');
const path = require('path');

const ROOT        = path.resolve(__dirname, '..');
const RESULTS_DIR = path.join(ROOT, 'evaluation', 'results');
const FIXTURE_DIR = path.join(ROOT, 'evaluation', 'fixtures');

// Settings shared with run-visual-diff.js so the numbers describe the real tool
const PIXEL_THRESHOLD = 0.1;   // pixelmatch per-pixel colour tolerance
const FLAG_THRESHOLDS = [0.05, 0.1, 0.5, 1.0]; // % of pixels that must change to be flagged (0.5 = the tool's current pass rule)
const REPEATS         = 3;     // repeated comparisons per case, for timing and determinism
const VIEWPORT        = { width: 1280, height: 800 };

const ALL_BROWSERS = [
  { key: 'chrome', label: 'Chrome', launch: () => chromium.launch({ headless: true, channel: 'chrome' }) },
  { key: 'edge',   label: 'Edge',   launch: () => chromium.launch({ headless: true, channel: 'msedge' }) },
  { key: 'safari', label: 'Safari', launch: () => webkit.launch({ headless: true }) },
];

// ── Baseline page ──────────────────────────────────────────────────────────
const BASELINE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Evaluation baseline</title>
<style>
  body { margin:0; font-family:Arial, sans-serif; background:#fff; color:#1d2433; height:1000px; }
  header { background:#1d3461; color:#fff; padding:24px 40px; font-size:24px; font-weight:bold; }
  .hero { margin:40px; padding:40px; background:#eef2f9; border-radius:12px; height:260px; }
  h1 { margin:0 0 12px; font-size:32px; }
  .hero p { font-size:16px; line-height:1.5; margin:0 0 24px; }
  .btn { display:inline-block; padding:14px 26px; background:#2f5bd3; color:#fff; border-radius:8px; font-size:18px; text-decoration:none; }
  .intro { font-size:16px; line-height:1.5; margin:0 40px 24px; }
  .cards { display:flex; gap:20px; margin:30px 40px; }
  .card { flex:1; height:160px; background:#f7f9fc; border:1px solid #dde2ec; border-radius:10px; }
  .band { height:120px; background:#fff3d6; margin:0 40px 20px; border-radius:8px; }
  footer { height:80px; background:#1d2433; }
</style></head>
<body>
  <header>Evaluation site</header>
  <div class="hero" id="hero">
    <h1>Welcome</h1>
    <p>Sample paragraph text used for the evaluation.</p>
    <a class="btn" id="cta">Get started</a>
  </div>
  <p class="intro" id="intro">Second paragraph describing the product in simple words.</p>
  <div class="cards">
    <div class="card" id="c1"></div>
    <div class="card" id="c2"></div>
    <div class="card" id="c3"></div>
  </div>
  <footer></footer>
</body></html>`;

/**
 * Each case changes exactly one thing relative to BASELINE.
 * changed = ground truth (true means a real visual change exists).
 * @type {{ id: string, changed: boolean, description: string, apply: (html: string) => string }[]}
 */
const CASES = [
  {
    id: 'control-identical', changed: false,
    description: 'Control: same page twice. Must not be flagged.',
    apply: (html) => html,
  },
  {
    id: 'control-repeat', changed: false,
    description: 'Control: second identical capture (checks run-to-run stability).',
    apply: (html) => html,
  },
  {
    id: 'button-colour', changed: true,
    description: 'Call-to-action button colour changed from blue to red.',
    apply: (html) => replaceOnce(html, 'background:#2f5bd3', 'background:#d33f2f'),
  },
  {
    id: 'text-wording', changed: true,
    description: 'Button text changed from "Get started" to "Start now".',
    apply: (html) => replaceOnce(html, 'Get started', 'Start now'),
  },
  {
    id: 'element-shifted', changed: true,
    description: 'Hero block shifted 10px to the right.',
    apply: (html) => replaceOnce(html, '.hero { margin:40px;', '.hero { margin:40px 40px 40px 50px;'),
  },
  {
    id: 'font-size', changed: true,
    description: 'Body paragraph font size increased from 16px to 18px.',
    apply: (html) => replaceOnce(html, '.hero p { font-size:16px;', '.hero p { font-size:18px;'),
  },
  {
    id: 'thin-border', changed: true,
    description: 'Card border changed from light grey to dark (1px lines only).',
    apply: (html) => replaceOnce(html, 'border:1px solid #dde2ec', 'border:1px solid #1d2433'),
  },
  {
    id: 'card-removed', changed: true,
    description: 'Middle card removed from the page.',
    apply: (html) => replaceOnce(html, '<div class="card" id="c2"></div>', ''),
  },
  {
    id: 'section-added', changed: true,
    description: 'New coloured band added above the footer.',
    apply: (html) => replaceOnce(html, '<footer></footer>', '<div class="band"></div><footer></footer>'),
  },
  {
    id: 'one-character', changed: true,
    description: 'Heading changed by one character ("Welcome" to "Welcome!").',
    apply: (html) => replaceOnce(html, '<h1>Welcome</h1>', '<h1>Welcome!</h1>'),
  },
];

/** @param {string} html @param {string} from @param {string} to */
function replaceOnce(html, from, to) {
  if (!html.includes(from)) throw new Error(`Fixture text not found: ${from}`);
  return html.replace(from, to);
}

/** @param {Buffer} a @param {Buffer} b */
function comparePng(a, b) {
  const A = PNG.sync.read(a);
  const B = PNG.sync.read(b);
  if (A.width !== B.width || A.height !== B.height) {
    return { pct: 100, diffPixels: A.width * A.height, totalPixels: A.width * A.height };
  }
  const total = A.width * A.height;
  const out = new PNG({ width: A.width, height: A.height });
  const diffPixels = pixelmatch(A.data, B.data, out.data, A.width, A.height, {
    threshold: PIXEL_THRESHOLD,
    includeAA: false,
  });
  return { pct: (diffPixels / total) * 100, diffPixels, totalPixels: total };
}

/** @param {import('@playwright/test').BrowserContext} ctx @param {string} html */
async function screenshot(ctx, html) {
  const page = await ctx.newPage();
  try {
    await page.setContent(html, { waitUntil: 'load' });
    return await page.screenshot({ fullPage: true, animations: 'disabled' });
  } finally {
    await page.close();
  }
}

/** @param {number[]} values @param {number} p */
function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((x, y) => x - y);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

/** @param {number} a @param {number} b */
function ratio(a, b) {
  return b ? a / b : null;
}

/**
 * @param {{ changed: boolean, diffPct: number }[]} rows
 * @param {number} threshold
 */
function metricsFor(rows, threshold) {
  let TP = 0, FN = 0, FP = 0, TN = 0;
  for (const row of rows) {
    const flagged = row.diffPct >= threshold;
    if (row.changed) { if (flagged) TP++; else FN++; }
    else { if (flagged) FP++; else TN++; }
  }
  return {
    TP, FN, FP, TN,
    accuracy:  ratio(TP + TN, TP + TN + FP + FN),
    precision: ratio(TP, TP + FP),
    recall:    ratio(TP, TP + FN),
    fpr:       ratio(FP, FP + TN),
  };
}

/** @param {number | null} value @param {number} digits */
function fmt(value, digits = 3) {
  return value === null || value === undefined ? 'n/a' : value.toFixed(digits);
}

/** @param {number | null} value */
function fmtPct(value) {
  return value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

async function main() {
  const only = process.argv[2];
  const browsers = only ? ALL_BROWSERS.filter((b) => b.key === only) : ALL_BROWSERS;
  if (!browsers.length) {
    console.error(`Unknown browser "${only}". Use chrome, edge or safari.`);
    process.exit(1);
  }

  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(FIXTURE_DIR, 'baseline.html'), BASELINE);
  for (const c of CASES) {
    fs.writeFileSync(path.join(FIXTURE_DIR, `${c.id}.html`), c.apply(BASELINE));
  }

  /** @type {any[]} */
  const rows = [];
  /** @type {string[]} */
  const notes = [];

  for (const b of browsers) {
    console.log(`\n── ${b.label} ──`);
    let browser;
    try {
      browser = await b.launch();
    } catch (err) {
      const message = String(err.message).split('\n')[0];
      notes.push(`${b.label} could not start: ${message}`);
      console.log(`  SKIPPED: ${b.label} could not start. ${message}`);
      continue;
    }
    const ctx = await browser.newContext({ viewport: VIEWPORT });

    for (const c of CASES) {
      const variantHtml = c.apply(BASELINE);
      const diffs = [];
      const captureMs = [];
      const diffMs = [];

      for (let rep = 0; rep < REPEATS; rep++) {
        const t0 = performance.now();
        const baseShot = await screenshot(ctx, BASELINE);
        const variantShot = await screenshot(ctx, variantHtml);
        const t1 = performance.now();
        const result = comparePng(baseShot, variantShot);
        const t2 = performance.now();
        diffs.push(result.pct);
        captureMs.push(t1 - t0);
        diffMs.push(t2 - t1);
      }

      const row = {
        browser: b.label,
        case: c.id,
        changed: c.changed,
        description: c.description,
        diffPct: diffs[0],
        diffPctMin: Math.min(...diffs),
        diffPctMax: Math.max(...diffs),
        captureMs: mean(captureMs),
        diffMs: mean(diffMs),
        totalMs: mean(captureMs) + mean(diffMs),
      };
      rows.push(row);
      console.log(`  ${c.id.padEnd(18)} diff ${row.diffPct.toFixed(3)}%  (repeats ${row.diffPctMin.toFixed(3)}–${row.diffPctMax.toFixed(3)})  ${row.totalMs.toFixed(0)} ms`);
    }

    await ctx.close();
    await browser.close();
  }

  if (!rows.length) {
    console.error('No results were produced. Check the browser notes above.');
    process.exit(1);
  }

  const summary = buildSummary(rows, browsers, notes);
  fs.writeFileSync(path.join(RESULTS_DIR, 'summary.md'), summary.markdown);
  fs.writeFileSync(path.join(RESULTS_DIR, 'summary.json'), JSON.stringify(summary.json, null, 2));
  fs.writeFileSync(path.join(RESULTS_DIR, 'results.csv'), toCsv(rows, [
    'browser', 'case', 'changed', 'diffPct', 'diffPctMin', 'diffPctMax', 'captureMs', 'diffMs', 'totalMs',
  ]));
  fs.writeFileSync(path.join(RESULTS_DIR, 'metrics.csv'), toCsv(summary.metricRows, [
    'browser', 'threshold', 'TP', 'FN', 'FP', 'TN', 'accuracy', 'precision', 'recall', 'fpr',
  ]));

  console.log(`\nSaved to ${path.relative(ROOT, RESULTS_DIR)}/ (summary.md, metrics.csv, results.csv, summary.json)`);
  console.log(`Fixtures: ${path.relative(ROOT, FIXTURE_DIR)}/`);
}

/** @param {number[]} values */
function mean(values) {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/** @param {any[]} rows @param {string[]} columns */
function toCsv(rows, columns) {
  const escape = (v) => {
    if (typeof v === 'number') return Number.isFinite(v) ? String(Number(v.toFixed(4))) : '';
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.join(','), ...rows.map((r) => columns.map((c) => escape(r[c])).join(','))].join('\n') + '\n';
}

/**
 * @param {any[]} rows
 * @param {{ label: string }[]} browsers
 * @param {string[]} notes
 */
function buildSummary(rows, browsers, notes) {
  const groups = [...browsers.map((b) => b.label)];
  const metricRows = [];
  const timing = [];

  for (const label of groups) {
    const own = rows.filter((r) => r.browser === label);
    if (!own.length) continue;
    for (const t of FLAG_THRESHOLDS) {
      metricRows.push({ browser: label, threshold: t, ...metricsFor(own, t) });
    }
    const totals = own.map((r) => r.totalMs);
    timing.push({
      browser: label,
      captureMeanMs: mean(own.map((r) => r.captureMs)),
      diffMeanMs: mean(own.map((r) => r.diffMs)),
      totalMeanMs: mean(totals),
      totalP95Ms: percentile(totals, 95),
    });
  }
  const allMetrics = FLAG_THRESHOLDS.map((t) => ({ threshold: t, ...metricsFor(rows, t) }));

  // Determinism: controls should be exactly 0% in every repeat
  const controls = rows.filter((r) => !r.changed);
  const controlMax = controls.length ? Math.max(...controls.map((r) => r.diffPctMax)) : null;
  const changedMin = rows.filter((r) => r.changed).length
    ? Math.min(...rows.filter((r) => r.changed).map((r) => r.diffPctMin))
    : null;

  const defaultMetrics = metricRows.filter((m) => m.threshold === 0.5);
  const lines = [];
  lines.push('# Visual detection evaluation', '');
  lines.push(`Browsers: ${groups.join(', ')}  `);
  lines.push(`Viewport: ${VIEWPORT.width} × ${VIEWPORT.height}  `);
  lines.push(`Pixel tolerance: ${PIXEL_THRESHOLD}  · Repeats per case: ${REPEATS}  `);
  lines.push(`Flag rule: a comparison is flagged when the changed-pixel percentage is at or above the threshold.`, '');
  if (notes.length) lines.push('## Notes', '', ...notes.map((n) => `- ${n}`), '');

  lines.push('## Test cases (ground truth)', '', '| Case | Real change? | What was changed |', '| --- | --- | --- |');
  for (const c of CASES) lines.push(`| ${c.id} | ${c.changed ? 'Yes' : 'No (control)'} | ${c.description} |`);
  lines.push('');

  lines.push('## Results per case', '', '| Browser | Case | Real change? | Diff % | Diff % range over repeats | Time per comparison (ms) |', '| --- | --- | --- | --- | --- | --- |');
  for (const r of rows) {
    lines.push(`| ${r.browser} | ${r.case} | ${r.changed ? 'Yes' : 'No'} | ${r.diffPct.toFixed(3)} | ${r.diffPctMin.toFixed(3)} – ${r.diffPctMax.toFixed(3)} | ${r.totalMs.toFixed(0)} |`);
  }
  lines.push('');

  lines.push('## Detection at the current 0.5% rule', '', '| Browser | TP | FN | FP | TN | Accuracy | Precision | Recall | False-positive rate |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const m of defaultMetrics) {
    lines.push(`| ${m.browser} | ${m.TP} | ${m.FN} | ${m.FP} | ${m.TN} | ${fmtPct(m.accuracy)} | ${fmtPct(m.precision)} | ${fmtPct(m.recall)} | ${fmtPct(m.fpr)} |`);
  }
  lines.push('');

  lines.push('## Threshold sensitivity (all browsers together)', '', '| Threshold (%) | TP | FN | FP | TN | Accuracy | Precision | Recall | False-positive rate |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const m of allMetrics) {
    lines.push(`| ${m.threshold} | ${m.TP} | ${m.FN} | ${m.FP} | ${m.TN} | ${fmtPct(m.accuracy)} | ${fmtPct(m.precision)} | ${fmtPct(m.recall)} | ${fmtPct(m.fpr)} |`);
  }
  lines.push('');

  lines.push('## Execution time (ms per comparison, two screenshots plus diff)', '', '| Browser | Capture | Diff | Total (mean) | Total (95th percentile) |', '| --- | --- | --- | --- | --- |');
  for (const t of timing) {
    lines.push(`| ${t.browser} | ${t.captureMeanMs.toFixed(0)} | ${t.diffMeanMs.toFixed(1)} | ${t.totalMeanMs.toFixed(0)} | ${fmt(t.totalP95Ms, 0)} |`);
  }
  lines.push('');

  lines.push('## Determinism', '');
  lines.push(`- Highest diff on any control across repeats: ${fmt(controlMax, 3)}% (should be 0).`);
  lines.push(`- Lowest diff on any real change across repeats: ${fmt(changedMin, 3)}%.`, '');

  return {
    markdown: lines.join('\n'),
    metricRows,
    json: { settings: { PIXEL_THRESHOLD, FLAG_THRESHOLDS, REPEATS, VIEWPORT }, rows, metrics: metricRows, allMetrics, timing, notes, determinism: { controlMax, changedMin } },
  };
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
