#!/usr/bin/env node
/**
 * run-visual-diff.js
 *
 * All-in-one script: capture → diff → open report.
 * Usage:  node scripts/run-visual-diff.js
 *         node scripts/run-visual-diff.js desktop     (desktop viewport only)
 *         node scripts/run-visual-diff.js mobile      (mobile viewport only)
 *         node scripts/run-visual-diff.js tablet      (tablet viewport only)
 *
 * Every run captures and compares each page in Chrome, Edge and Safari (WebKit).
 */

// @ts-check
const { chromium, webkit } = require('@playwright/test');
const { PNG }      = require('pngjs');
const pixelmatch   = require('pixelmatch');
const fs           = require('fs');
const path         = require('path');
const { execSync } = require('child_process');
const { buildReport } = require('./report-builder');

const { PAGES } = require('../config/pages.config.js');

const SCREENSHOT_DIR = path.resolve('screenshots');
const REPORT_DIR     = path.resolve('diff-report');
const THRESHOLD      = 0.1;

// Added to every page load: switches off animations and transitions.
// Running it on each load (not after goto) avoids the "execution context was destroyed" crash.
const STABLE_CSS_INIT = `
document.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style');
  style.textContent = '*, *::before, *::after { animation-duration: 0s !important; transition-duration: 0s !important; }';
  document.head.appendChild(style);
});`;

const VIEWPORTS = [
  { label: 'desktop', width: 1440, height: 900  },
  { label: 'tablet',  width: 768,  height: 1024 }, // iPad portrait
  { label: 'mobile',  width: 375,  height: 812  },
];

// The three browsers, the same set the sanity tests use (see playwright.config.ts).
const BROWSERS = [
  {
    label: 'Chrome', key: 'chrome',
    launch: () => chromium.launch({ headless: true, channel: 'chrome' }),
    setupHint: 'Install Google Chrome on this computer.',
  },
  {
    label: 'Edge', key: 'edge',
    launch: () => chromium.launch({ headless: true, channel: 'msedge' }),
    setupHint: 'Install Microsoft Edge on this computer.',
  },
  {
    label: 'Safari', key: 'safari',
    launch: () => webkit.launch({ headless: true }),
    setupHint: 'Run: npx playwright install webkit',
  },
];

const viewportFilter = process.argv[2]; // optional: 'desktop' | 'mobile'
const activeViewports = viewportFilter
  ? VIEWPORTS.filter(v => v.label === viewportFilter)
  : VIEWPORTS;

(async () => {
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(' EDS Visual Diff — capture + compare');
  for (const p of PAGES.filter((p) => !p.skip)) {
    console.log(`  ${p.name}: ${p.sourceUrl}  vs  ${p.targetUrl}`);
  }
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  // ── Step 1: Capture (every browser × every viewport) ─────────────────────
  /** @type {string[]} */
  const failedCaptures = [];

  for (const b of BROWSERS) {
    console.log(`\n  ── ${b.label} ──`);
    let browser;
    try {
      browser = await b.launch();
    } catch (err) {
      const technical = String(err.message).split('\n')[0];
      failedCaptures.push({ label: `${b.label} | browser`, url: '(browser did not start)', reason: `${b.label} could not be started. ${b.setupHint}`, technical });
      console.log(`  FAILED: ${b.label} could not be started. ${b.setupHint}`);
      continue;
    }

    for (const vp of activeViewports) {
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        ignoreHTTPSErrors: true,
      });
      await ctx.addInitScript(STABLE_CSS_INIT);

      for (const pageConfig of PAGES) {
        if (pageConfig.skip) continue;

        const dir = path.join(SCREENSHOT_DIR, b.key, vp.label, slugify(pageConfig.name));
        fs.mkdirSync(dir, { recursive: true });

        for (const [env, url] of [['source', pageConfig.sourceUrl], ['target', pageConfig.targetUrl]]) {
          const dest = path.join(dir, `${env}.png`);
          // Remove the old screenshot first, so a failed capture cannot be compared by mistake
          fs.rmSync(dest, { force: true });
          process.stdout.write(`  [${env.toUpperCase()}][${b.label}][${vp.label}] ${pageConfig.name} … `);
          const error = await captureWithRetry(ctx, url, pageConfig, dest);
          if (error) {
            const reason = explainError(error);
            failedCaptures.push({ label: `${env} | ${b.label} | ${vp.label} | ${pageConfig.name}`, url, reason, technical: error });
            console.log(`FAILED: ${reason}`);
          } else {
            console.log('done');
          }
        }
      }

      await ctx.close();
    }

    await browser.close();
  }

  // ── Step 2: Diff + build report ──────────────────────────────────────────
  console.log('\n  Building diff report …');
  fs.mkdirSync(REPORT_DIR, { recursive: true });

  /** @type {import('./report-builder').DiffResult[]} */
  const results = [];

  // Only the browsers and viewports run in this session. Old folders are ignored.
  for (const b of BROWSERS) {
    for (const vp of activeViewports) {
      // Iterate in workbook (S No.) order so the report matches pages.xlsx
      for (const pageConfig of PAGES) {
        if (pageConfig.skip) continue;

        const slug       = slugify(pageConfig.name);
        const dir        = path.join(SCREENSHOT_DIR, b.key, vp.label, slug);
        const sourcePath = path.join(dir, 'source.png');
        const targetPath = path.join(dir, 'target.png');
        const diffPath   = path.join(dir, 'diff.png');

        if (!fs.existsSync(sourcePath) || !fs.existsSync(targetPath)) continue;

        const sImg = PNG.sync.read(fs.readFileSync(sourcePath));
        const tImg = PNG.sync.read(fs.readFileSync(targetPath));
        const w    = Math.max(sImg.width, tImg.width);
        const h    = Math.max(sImg.height, tImg.height);
        const diff = new PNG({ width: w, height: h });

        const diffPx = pixelmatch(
          padImage(sImg, w, h).data,
          padImage(tImg, w, h).data,
          diff.data, w, h,
          { threshold: THRESHOLD, includeAA: false },
        );

        fs.writeFileSync(diffPath, PNG.sync.write(diff));

        const total  = w * h;
        const pct    = (diffPx / total) * 100;
        const status = pct < 0.5 ? 'PASS' : 'FAIL';
        console.log(`  [${status}] ${b.label}/${vp.label}/${slug} — ${pct.toFixed(2)}% diff`);

        results.push({
          browser: b.label, page: slug, viewport: vp.label,
          diffPixels: diffPx, totalPixels: total, diffPct: pct,
          sourceUrl: pageConfig.sourceUrl,
          targetUrl: pageConfig.targetUrl,
          sourceSrc: toDataURL(sourcePath),
          targetSrc: toDataURL(targetPath),
          diffSrc:   toDataURL(diffPath),
        });
      }
    }
  }

  const reportPath = buildReport(results, REPORT_DIR);
  console.log(`\n  Report saved → ${reportPath}`);

  // ── Step 3: Open browser ─────────────────────────────────────────────────
  console.log('  Opening report in browser …\n');
  try {
    execSync(`start "" "${reportPath}"`, { stdio: 'ignore' });
  } catch {
    console.log(`  Open manually: ${reportPath}`);
  }

  // ── Summary of skipped pages ─────────────────────────────────────────────
  if (failedCaptures.length) {
    console.log(`\n========================================================`);
    console.log(` ${failedCaptures.length} PAGE CAPTURE(S) FAILED - these pages are NOT in the report`);
    console.log(`========================================================`);
    for (const f of failedCaptures) {
      console.log(`\n  Page:      ${f.label}`);
      console.log(`  URL:       ${f.url}`);
      console.log(`  Reason:    ${f.reason}`);
      console.log(`  Technical: ${f.technical}`);
    }
    console.log('\n  What to do: open the URL above in Chrome. If it loads there, the site is');
    console.log('  blocking automated browsers. If it does not load, check the URL or the network.');
    process.exitCode = 1;
  }
})();

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} url
 * @param {{ waitForSelector?: string, waitMs?: number, fullPage?: boolean }} config
 * @param {string} outputPath
 */
async function capture(page, url, config, outputPath) {
  await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
  // Extra settle time for heavy SPAs / ad-heavy pages
  await page.waitForTimeout(2000);

  if (config.waitForSelector) {
    await page.waitForSelector(config.waitForSelector, { timeout: 15_000 }).catch(() => {});
  }

  // Scroll to trigger lazy-loaded images then return to top
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      const t = setInterval(() => {
        window.scrollBy(0, 400);
        if (window.scrollY + window.innerHeight >= document.body.scrollHeight) {
          clearInterval(t);
          window.scrollTo(0, 0);
          resolve(undefined);
        }
      }, 80);
    });
  });

  await page.waitForTimeout(config.waitMs ?? 600);
  await page.screenshot({ path: outputPath, fullPage: config.fullPage !== false, animations: 'disabled' });
}

/**
 * Turns a raw Playwright/Chrome error into a plain-language reason.
 * @param {string} message
 * @returns {string}
 */
function explainError(message) {
  const m = message.toLowerCase();
  if (m.includes('err_http2_protocol_error') || m.includes('err_http2')) {
    return 'The site closed the connection while loading (HTTP/2 error). This usually means the site is blocking automated browsers, or a firewall or proxy is interfering.';
  }
  if (m.includes('err_name_not_resolved')) {
    return 'The domain name could not be found. Check the spelling of the URL.';
  }
  if (m.includes('err_connection_refused')) {
    return 'The server refused the connection. The site may be down.';
  }
  if (m.includes('err_connection_reset') || m.includes('err_connection_closed')) {
    return 'The connection was dropped by the site or the network.';
  }
  if (m.includes('err_cert') || m.includes('certificate')) {
    return 'The site’s security certificate is invalid or not trusted.';
  }
  if (m.includes('err_timed_out') || m.includes('timeout')) {
    return 'The page did not finish loading within the time limit (60 seconds). The site may be slow, or it may be waiting on a blocked resource.';
  }
  if (m.includes('execution context was destroyed') || m.includes('navigation')) {
    return 'The page redirected or reloaded during the capture.';
  }
  if (m.includes('err_aborted')) {
    return 'The page load was cancelled, usually because the site redirected to another address.';
  }
  return 'The page could not be captured. See the technical detail below.';
}

/**
 * Tries one page capture up to two times. Each try uses a new tab, so a broken
 * tab cannot affect the next page. Returns null on success, or the error message.
 * @param {import('@playwright/test').BrowserContext} ctx
 * @param {string} url
 * @param {{ waitForSelector?: string, waitMs?: number, fullPage?: boolean }} config
 * @param {string} outputPath
 * @returns {Promise<string | null>}
 */
async function captureWithRetry(ctx, url, config, outputPath) {
  let lastError = 'unknown error';
  for (let attempt = 1; attempt <= 2; attempt++) {
    const page = await ctx.newPage();
    try {
      await capture(page, url, config, outputPath);
      return null;
    } catch (err) {
      lastError = String(err.message).split('\n')[0];
    } finally {
      await page.close().catch(() => {});
    }
  }
  return lastError;
}

/**
 * @param {import('pngjs').PNG} img
 * @param {number} w
 * @param {number} h
 */
function padImage(img, w, h) {
  if (img.width === w && img.height === h) return img;
  const out = new PNG({ width: w, height: h });
  out.data.fill(255);
  PNG.bitblt(img, out, 0, 0, img.width, img.height, 0, 0);
  return out;
}

/** @param {string} p */
function toDataURL(p) {
  return `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`;
}

/** @param {string} t */
function slugify(t) {
  return t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

