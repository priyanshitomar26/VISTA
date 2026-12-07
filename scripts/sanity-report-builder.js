// @ts-nocheck

const fs = require('fs');
const path = require('path');

/**
 * Builds a self-contained HTML sanity report.
 * Each page gets one card: a check-by-browser table (Chrome, Edge, Safari),
 * a plain-language explanation of every check, and the page metadata.
 * The filter buttons hide passing pages and, in "need a look" mode, passing checks.
 *
 * @param {any} data Playwright JSON reporter output
 * @param {string} outDir
 * @param {Record<string, PageMetadata>} metadata
 */
function buildSanityReport(data, outDir, metadata = {}) {
  fs.mkdirSync(outDir, { recursive: true });

  const checks = flattenSpecs(data.suites ?? []);
  const html = buildHtml(checks, metadata);
  const htmlPath = path.join(outDir, 'index.html');
  fs.writeFileSync(htmlPath, html);
  return htmlPath;
}

/** @typedef {{ title: string, description: string, speed: number, statusCode: number, error?: string }} PageMetadata */
/** @typedef {{ title: string, label: string, url: string, browser: string, status: 'passed'|'failed'|'flaky'|'skipped', duration: number, error: string }} Check */

const BROWSER_NAMES = {
  'chrome-desktop': 'Chrome',
  'edge-desktop': 'Edge',
  'safari-desktop': 'Safari',
};
const BROWSER_ORDER = ['Chrome', 'Edge', 'Safari'];

const CHECK_HELP = {
  'Website Load Successfully': 'The page opens and returns a successful (non-error) HTTP status.',
  'Header Visible': 'The site header is shown at the top of the page.',
  'Footer Visible': 'The footer appears after scrolling to the bottom of the page.',
  'Logo is Clickable': 'The header logo links to the home page.',
  'Any Critical console Errors': 'The page does not log JavaScript errors in the browser console.',
  'Search is working': 'Searching for a term opens results that contain that term.',
  'Open Graph Metadata': 'The home page has the title and description tags used when shared.',
};

/** @param {any[]} suites @param {string[]} parentTitles @returns {Check[]} */
function flattenSpecs(suites, parentTitles = []) {
  const checks = [];
  for (const suite of suites) {
    const titles = suite.title ? [...parentTitles, suite.title] : parentTitles;
    for (const spec of suite.specs ?? []) {
      const title = [...titles, spec.title].join(' › ');
      // One spec runs once per browser project, so read every test, not only the first.
      for (const test of spec.tests ?? []) {
        const result = test.results?.[test.results.length - 1];
        checks.push({
          title,
          label: checkLabel(title),
          url: extractUrl(title) || 'Unspecified URL',
          browser: BROWSER_NAMES[test.projectName] ?? test.projectName ?? 'Browser',
          status: toStatus(test.status),
          duration: result?.duration ?? 0,
          error: cleanError(result?.error?.message ?? result?.errors?.[0]?.message ?? ''),
        });
      }
    }
    checks.push(...flattenSpecs(suite.suites ?? [], titles));
  }
  return checks;
}

/** @param {string} status */
function toStatus(status) {
  if (status === 'expected') return 'passed';
  if (status === 'flaky') return 'flaky';
  if (status === 'skipped') return 'skipped';
  return 'failed';
}

/** Removes terminal colour codes that Playwright adds to error text. @param {string} message */
function cleanError(message) {
  return String(message).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\[\d+m/g, '').trim();
}

/** @param {string} title */
function extractUrl(title) {
  const match = title.match(/https?:\/\/[^\s]+/);
  return match ? match[0] : '';
}

/** @param {string} value */
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character] ?? character));
}

/** @param {string} title */
function checkLabel(title) {
  const value = title.toLowerCase();
  if (value.includes('page loads')) return 'Website Load Successfully';
  if (value.includes('header is visible')) return 'Header Visible';
  if (value.includes('footer is visible')) return 'Footer Visible';
  if (value.includes('logo links')) return 'Logo is Clickable';
  if (value.includes('console errors')) return 'Any Critical console Errors';
  if (value.includes('search works')) return 'Search is working';
  if (value.includes('open graph metadata')) return 'Open Graph Metadata';
  return (title.split(' › ').pop() ?? title).replace(/\s+—\s+https?:\/\/[^\s]+$/, '');
}

/** @param {string} url */
function pageNameFromUrl(url) {
  try {
    const pathname = new URL(url).pathname.replace(/\/$/, '');
    if (!pathname) return 'Home';
    const lastSegment = decodeURIComponent(pathname.split('/').pop() || 'page');
    return lastSegment.replace(/[-_]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  } catch {
    return 'Page';
  }
}

/** @template T @param {T[]} values @returns {T[]} */
function unique(values) {
  return [...new Set(values)];
}

/** @param {string[]} browsers */
function orderBrowsers(browsers) {
  return [...browsers].sort((a, b) => {
    const ia = BROWSER_ORDER.indexOf(a);
    const ib = BROWSER_ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });
}

const PLAIN_FAIL = {
  'Website Load Successfully': 'The page did not open properly.',
  'Header Visible': 'The header was missing from the page.',
  'Footer Visible': 'The footer was missing at the bottom of the page.',
  'Logo is Clickable': 'The logo did not link back to the home page.',
  'Any Critical console Errors': 'The page reported errors in the browser.',
  'Search is working': 'Search did not show matching results.',
  'Open Graph Metadata': 'Sharing details (title and description) are missing.',
};

/** @param {Check} check */
function plainReason(check) {
  return PLAIN_FAIL[check.label] || 'This check did not pass.';
}

/** @param {Check|undefined} check */
function statusPill(check) {
  if (!check) return '<span class="pill none">Not run</span>';
  if (check.status === 'passed') return '<span class="pill ok">Pass</span>';
  if (check.status === 'flaky') return '<span class="pill ok">Pass on retry</span>';
  if (check.status === 'skipped') return '<span class="pill none">Skipped</span>';
  return '<span class="pill bad">Fail</span>';
}

/** @param {Check|undefined} check */
function technicalHtml(check) {
  if (!check || check.status !== 'failed') return '';
  const reason = check.error || 'No error message was recorded for this check.';
  return `<details class="tech"><summary>Technical details</summary><pre>${escapeHtml(reason)}</pre></details>`;
}

/** @param {string} label @param {string} valueHtml */
function infoRow(label, valueHtml) {
  return `<div class="info"><span class="k">${escapeHtml(label)}</span><span class="v">${valueHtml}</span></div>`;
}

/** @param {string} url @param {Check[]} pageChecks @param {string[]} browsers @param {PageMetadata} meta @param {number} index */
function pageHtml(url, pageChecks, browsers, meta, index) {
  const name = pageNameFromUrl(url);
  const labels = unique(pageChecks.map((check) => check.label));
  const isOk = (check) => Boolean(check) && (check.status === 'passed' || check.status === 'flaky');
  const failed = pageChecks.filter((check) => check.status === 'failed').length;
  const passed = pageChecks.filter(isOk).length;
  const total = pageChecks.length;
  const overallPass = failed === 0;
  const percentage = total ? Math.round((passed / total) * 100) : 0;

  const checkCards = labels.map((label) => {
    const own = browsers.map((browser) => pageChecks.find((check) => check.label === label && check.browser === browser));
    const anyFail = own.some((check) => check?.status === 'failed');
    const failedBrowsers = own.filter((check) => check?.status === 'failed');
    const failNote = anyFail
      ? `<p class="why">${escapeHtml(plainReason(failedBrowsers[0]))}</p>`
      : '';
    const tiles = browsers.map((browser, i) => `
      <div class="btile">
        <span class="bname">${escapeHtml(browser)}</span>
        ${statusPill(own[i])}
        ${technicalHtml(own[i])}
      </div>`).join('');
    const help = CHECK_HELP[label] ? `<p class="help">${escapeHtml(CHECK_HELP[label])}</p>` : '';
    return `<div class="check ${anyFail ? 'check-fail' : 'check-pass'}">
      <div class="check-head">
        <div><h4>${escapeHtml(label)}</h4>${help}${failNote}</div>
        ${anyFail ? '<span class="pill bad">Needs a look</span>' : '<span class="pill ok">All browsers pass</span>'}
      </div>
      <div class="btiles">${tiles}</div>
    </div>`;
  }).join('');

  return `<details class="card ${overallPass ? 'card-pass' : 'card-fail'}" id="page-${index}" data-status="${overallPass ? 'pass' : 'fail'}" data-label="${escapeHtml(`${name} ${url}`.toLowerCase())}"${overallPass ? '' : ' open'}>
    <summary class="card-head">
      <span class="pill ${overallPass ? 'ok' : 'bad'}">${overallPass ? 'All checks pass' : `${failed} to review`}</span>
      <span class="card-title"><span class="card-name">${escapeHtml(name)}</span><span class="muted">${escapeHtml(hostOf(url))}</span></span>
      <span class="card-count">${passed} of ${total} checks pass</span>
    </summary>
    <div class="card-body">
      <div class="page-link"><span class="k">Page address</span><a class="link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a></div>
      <h3>About this page</h3>
      <div class="infos">
        ${infoRow('Page title', escapeHtml(meta.title || 'Not available'))}
        ${infoRow('Description', escapeHtml(meta.description || 'Not available'))}
        ${infoRow('Load time', escapeHtml(meta.speed ? `${meta.speed} ms` : 'Not available'))}
        ${infoRow('Status code', escapeHtml(String(meta.statusCode || 'Not available')))}
      </div>
      <h3>Checks</h3>
      ${checkCards}
      <h3>Result</h3>
      <div class="infos">
        ${infoRow('Overall', overallPass ? '<span class="pill ok">Pass</span>' : '<span class="pill bad">Fail</span>')}
        ${infoRow('Checks passed', `${percentage}% (${passed} of ${total})`)}
      </div>
    </div>
  </details>`;
}

/** @param {Check[]} checks @param {Record<string, PageMetadata>} metadata */
function buildHtml(checks, metadata) {
  const date = new Date().toLocaleString();
  const urls = unique(checks.map((check) => check.url));
  const browsers = orderBrowsers(unique(checks.map((check) => check.browser)));
  const passed = checks.filter((check) => check.status === 'passed' || check.status === 'flaky').length;
  const failedChecks = checks.filter((check) => check.status === 'failed');
  const failed = failedChecks.length;
  const total = checks.length;

  const pageData = urls.map((url) => ({
    url,
    name: pageNameFromUrl(url),
    checks: checks.filter((check) => check.url === url),
    meta: metadata[url] ?? { title: '', description: '', speed: 0, statusCode: 0 },
  }));
  const pageIndex = (url) => pageData.findIndex((page) => page.url === url);
  const failedPageCount = pageData.filter((page) => page.checks.some((check) => check.status === 'failed')).length;

  const headline = failed === 0
    ? `Good news: all ${total} checks pass on ${pageData.length} page${pageData.length === 1 ? '' : 's'} in ${browsers.join(', ')}.`
    : `${failed} of ${total} checks need a look. Each one is listed below with a link to its page.`;

  const needs = failed === 0 ? '' : `
    <section class="needs" aria-labelledby="needs-title">
      <h2 id="needs-title">Needs a look (${failed})</h2>
      <ul>
        ${failedChecks.map((check) => `<li>
          <a href="#page-${pageIndex(check.url)}">${escapeHtml(pageNameFromUrl(check.url))} · ${escapeHtml(check.browser)} · ${escapeHtml(check.label)}</a>
          <span class="muted">${escapeHtml(plainReason(check))}</span>
        </li>`).join('')}
      </ul>
    </section>`;

  const cards = pageData.map((page, index) => pageHtml(page.url, page.checks, browsers, page.meta, index)).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Sanity Test Report</title>
<style>${CSS}</style>
</head>
<body>
<main class="wrap">
  <header class="top">
    <h1>Sanity Test Report</h1>
    <p class="muted">Created ${escapeHtml(date)} · Checked in ${escapeHtml(browsers.join(', ') || 'no browsers')}</p>
  </header>

  <section class="summary ${failed ? 'summary-fail' : 'summary-pass'}">
    <p class="headline">${escapeHtml(headline)}</p>
    <div class="counts">
      <div class="count ok"><b>${passed}</b><span>Pass</span></div>
      <div class="count bad"><b>${failed}</b><span>Fail</span></div>
      <div class="count"><b>${pageData.length}</b><span>Pages</span></div>
      <div class="count"><b>${browsers.length}</b><span>Browsers</span></div>
    </div>
  </section>

  ${needs}

  <section class="help-box">
    <h2>How to read this</h2>
    <div class="help-grid">
      <div><span class="pill ok">Pass</span><p>The check worked in that browser.</p></div>
      <div><span class="pill bad">Fail</span><p>The check did not work. Open <b>Technical details</b> for the exact error.</p></div>
      <div><span class="pill none">Not run</span><p>That browser was not checked.</p></div>
    </div>
  </section>

  <noscript><p class="notice">JavaScript is turned off in this browser, so the filter buttons and search do not work. Every page is still shown below.</p></noscript>

  <section class="toolbar" aria-label="Filter and search">
    <div class="filters" role="group" aria-label="Show">
      <button type="button" class="filter active" data-filter="all" aria-pressed="true">Show all pages <span class="badge">${pageData.length}</span></button>
      <button type="button" class="filter" data-filter="fail" aria-pressed="false">Only pages that need a look <span class="badge">${failedPageCount}</span></button>
      <button type="button" class="filter" data-filter="pass" aria-pressed="false">Only pages that match <span class="badge">${pageData.length - failedPageCount}</span></button>
    </div>
    <input id="search" type="search" placeholder="Search by page name or address" autocomplete="off" aria-label="Search by page name or address">
  </section>
  <p class="status" id="status" role="status" aria-live="polite">Showing all ${pageData.length} pages.</p>

  <p class="empty" id="no-results" hidden>No pages match your search.</p>
  ${cards || '<p>No results were found in the test output.</p>'}

  <footer class="muted">Live website checks. Chrome, Edge and Safari run on desktop screen size.</footer>
</main>
<script>${SCRIPT}</script>
</body>
</html>`;
}

const CSS = `
  :root { --bg:#0b1630; --card:#14264a; --card2:#1a3158; --line:rgba(255,255,255,.14); --text:#f0f4ff; --muted:#b4c2e0; --ok:#5cf07a; --ok-bg:rgba(92,240,122,.14); --bad:#ff7b7b; --bad-bg:rgba(255,123,123,.16); --none:#b4c2e0; --link:#9cc6ff; --focus:#ffd166; }
  * { box-sizing:border-box; }
  [hidden] { display:none !important; }
  body { margin:0; background:var(--bg); color:var(--text); font-family:"Segoe UI", Arial, sans-serif; font-size:16px; line-height:1.5; }
  .wrap { max-width:1100px; margin:0 auto; padding:28px 20px 56px; }
  h1 { margin:0; font-size:30px; }
  h2 { font-size:20px; margin:0 0 10px; }
  h3 { font-size:17px; margin:22px 0 10px; }
  h4 { font-size:17px; margin:0; }
  .muted { color:var(--muted); font-size:14px; }
  .top p { margin:6px 0 0; }
  .summary { border-radius:14px; padding:20px 22px; margin:20px 0; background:var(--card); border:1px solid var(--line); }
  .summary-pass { border-left:8px solid var(--ok); }
  .summary-fail { border-left:8px solid var(--bad); }
  .headline { font-size:19px; margin:0 0 16px; font-weight:600; }
  .counts { display:flex; flex-wrap:wrap; gap:12px; }
  .count { background:var(--card2); border-radius:12px; padding:12px 20px; min-width:130px; }
  .count b { display:block; font-size:30px; line-height:1.1; }
  .count span { color:var(--muted); font-size:14px; }
  .count.ok b { color:var(--ok); } .count.bad b { color:var(--bad); }
  .needs { background:var(--bad-bg); border:1px solid rgba(255,123,123,.45); border-radius:14px; padding:18px 22px; margin-bottom:20px; }
  .needs ul { list-style:none; margin:0; padding:0; display:grid; gap:8px; }
  .needs li { display:flex; flex-wrap:wrap; justify-content:space-between; gap:6px 16px; background:var(--card); border-radius:10px; padding:10px 14px; }
  .needs a { color:var(--text); font-weight:600; text-decoration:none; }
  .needs a:hover { text-decoration:underline; }
  .help-box { background:var(--card); border-radius:14px; padding:18px 22px; margin-bottom:20px; border:1px solid var(--line); }
  .help-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(230px,1fr)); gap:16px; }
  .help-grid p { margin:8px 0 0; font-size:15px; }
  .notice { background:var(--card2); border-radius:10px; padding:12px 14px; margin:0 0 16px; }
  .toolbar { display:flex; flex-wrap:wrap; gap:12px; align-items:center; justify-content:space-between; margin:8px 0 8px; }
  .filters { display:flex; gap:8px; flex-wrap:wrap; }
  .filter { font:inherit; font-size:15px; font-weight:600; padding:10px 16px; border-radius:10px; border:1px solid var(--line); background:var(--card); color:var(--text); cursor:pointer; }
  .filter.active { background:var(--text); color:var(--bg); border-color:var(--text); }
  .badge { display:inline-block; margin-left:6px; padding:1px 9px; border-radius:999px; background:rgba(127,140,170,.25); font-size:13px; }
  .filter.active .badge { background:rgba(11,22,48,.14); }
  .status { color:var(--muted); font-size:15px; margin:0 0 16px; }
  #search { flex:1 1 260px; font:inherit; font-size:15px; padding:10px 14px; border-radius:10px; border:1px solid var(--line); background:var(--card); color:var(--text); }
  #search::placeholder { color:var(--muted); }
  .filter:focus-visible, #search:focus, summary:focus-visible, a:focus-visible { outline:3px solid var(--focus); outline-offset:2px; }
  .pill { display:inline-block; font-size:14px; font-weight:700; padding:4px 12px; border-radius:999px; white-space:nowrap; }
  .pill.ok { color:var(--ok); background:var(--ok-bg); } .pill.bad { color:var(--bad); background:var(--bad-bg); } .pill.none { color:var(--none); background:rgba(255,255,255,.08); }
  .ok { color:var(--ok); } .bad { color:var(--bad); }
  .card { background:var(--card); border-radius:14px; border:1px solid var(--line); margin-bottom:16px; overflow:hidden; }
  .card-fail { border-left:8px solid var(--bad); }
  .card-pass { border-left:8px solid var(--ok); }
  .card-head { display:flex; flex-wrap:wrap; align-items:center; gap:12px 18px; padding:18px 22px; cursor:pointer; list-style:none; }
  .card-head::-webkit-details-marker { display:none; }
  .card-head::after { content:"Show"; margin-left:auto; color:var(--link); font-weight:600; font-size:14px; }
  .card[open] > .card-head::after { content:"Hide"; }
  .card-title { display:flex; flex-direction:column; flex:1 1 220px; }
  .card-name { font-size:21px; font-weight:700; }
  .card-count { color:var(--muted); font-size:15px; }
  .card-body { padding:4px 22px 22px; border-top:1px solid var(--line); }
  .k { display:block; color:var(--muted); font-size:13px; font-weight:700; text-transform:uppercase; letter-spacing:.05em; margin-bottom:4px; }
  .page-link { background:var(--card2); border-radius:10px; padding:12px 14px; margin-top:16px; }
  .link { color:var(--link); word-break:break-all; font-size:15px; }
  .infos { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px,1fr)); gap:10px; }
  .info { background:var(--card2); border-radius:10px; padding:12px 14px; }
  .info .v { font-size:16px; font-weight:600; word-break:break-word; }
  .check { background:var(--card2); border-radius:12px; padding:14px 16px; margin-bottom:12px; border-left:5px solid var(--ok); }
  .check-fail { border-left-color:var(--bad); }
  .check-head { display:flex; justify-content:space-between; gap:12px; align-items:flex-start; flex-wrap:wrap; }
  .help { margin:4px 0 0; color:var(--muted); font-size:14px; }
  .why { margin:6px 0 0; color:var(--bad); font-weight:600; font-size:15px; }
  .btiles { display:grid; grid-template-columns:repeat(auto-fit, minmax(170px,1fr)); gap:10px; margin-top:12px; }
  .btile { background:var(--card); border-radius:10px; padding:10px 12px; display:flex; flex-direction:column; gap:6px; align-items:flex-start; }
  .bname { font-weight:700; font-size:15px; }
  .tech { margin-top:4px; width:100%; }
  .tech summary { cursor:pointer; color:var(--link); font-size:13px; text-decoration:underline; }
  .tech pre { white-space:pre-wrap; word-break:break-word; background:#2a1420; color:#ffd6d6; border:1px solid #6b2a3a; border-radius:8px; padding:10px; font-size:12px; max-height:260px; overflow:auto; margin:8px 0 0; font-family:Consolas, monospace; }
  .empty { color:var(--muted); font-size:16px; }
  footer { margin-top:24px; }
  @media (max-width:640px) { .card-count { width:100%; } .card-head::after { display:none; } }
`;

const SCRIPT = `
(function () {
  var search = document.getElementById('search');
  var buttons = [].slice.call(document.querySelectorAll('.filter'));
  var cards = [].slice.call(document.querySelectorAll('.card'));
  var statusLine = document.getElementById('status');
  var noResults = document.getElementById('no-results');
  var mode = 'all';

  function plural(n, word) {
    return n + ' ' + word + (n === 1 ? '' : 's');
  }

  function apply() {
    var rawQuery = search.value.trim();
    var query = rawQuery.toLowerCase();
    var needsLookOnly = mode === 'fail';
    var matchOnly = mode === 'pass';
    var pagesShown = 0;
    var checksShown = 0;

    cards.forEach(function (card) {
      var statusOk = mode === 'all' || card.getAttribute('data-status') === (needsLookOnly ? 'fail' : 'pass');
      var textOk = !query || card.getAttribute('data-label').indexOf(query) !== -1;
      var show = statusOk && textOk;
      card.hidden = !show;
      if (!show) return;
      pagesShown += 1;

      // In "need a look" mode, passing checks are hidden inside each page
      card.querySelectorAll('.check').forEach(function (check) {
        var hideCheck = (needsLookOnly && !check.classList.contains('check-fail')) || (matchOnly && check.classList.contains('check-fail'));
        check.hidden = hideCheck;
        if (!hideCheck) checksShown += 1;
      });
    });

    noResults.hidden = pagesShown > 0;

    var text = needsLookOnly
      ? 'Showing ' + plural(pagesShown, 'page') + ' that need a look, with ' + plural(checksShown, 'check') + ' to review. Passing checks are hidden.'
      : matchOnly
        ? 'Showing ' + plural(pagesShown, 'page') + ' that match, with ' + plural(checksShown, 'passing check') + '. Pages that need a look are hidden.'
        : 'Showing all ' + plural(pagesShown, 'page') + ' and ' + plural(checksShown, 'check') + '.';
    if (query) text += ' Search "' + rawQuery + '" found ' + plural(pagesShown, 'page') + '.';
    statusLine.textContent = text;
  }

  function setMode(name) {
    mode = name;
    buttons.forEach(function (b) {
      var on = b.getAttribute('data-filter') === name;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    apply();
  }

  buttons.forEach(function (button) {
    button.addEventListener('click', function () {
      setMode(button.getAttribute('data-filter'));
    });
  });
  search.addEventListener('input', apply);

  // Open a page when its link in "Needs a look" is clicked
  function openFromHash() {
    var id = location.hash.slice(1);
    var target = id ? document.getElementById(id) : null;
    if (!target) return;
    if (target.closest('[hidden]')) {
      search.value = '';
      setMode('all');
    }
    target.open = true;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  window.addEventListener('hashchange', openFromHash);

  apply();
})();
`;

/** @param {string} url */
function hostOf(url) {
  try { return new URL(url).host; } catch { return url; }
}

module.exports = { buildSanityReport };
