// @ts-check
/**
 * Shared visual-diff HTML report builder, written for non-technical readers.
 * - Plain-English summary and a "needs a look" list at the top
 * - One collapsible card per page; pages that match start collapsed
 * - One tile per browser and screen size, with Original / New / Differences tabs
 * - Filter buttons with counts. "Only pages that differ" hides matching pages
 *   and matching comparisons, and a status line confirms what is shown.
 */
const fs   = require('fs');
const path = require('path');

const CSS_SRC = path.resolve(__dirname, '../report-assets/styles.css');
const PASS_BELOW_PCT = 0.5;
const BROWSER_ORDER = ['Chrome', 'Edge', 'Safari'];
const VIEWPORT_ORDER = ['desktop', 'tablet', 'mobile'];
const VIEWPORT_SIZES = { desktop: '1440 × 900', tablet: '768 × 1024', mobile: '375 × 812' };

/**
 * @typedef {object} DiffResult
 * @property {string} browser
 * @property {string} page
 * @property {string} viewport
 * @property {number} diffPixels
 * @property {number} totalPixels
 * @property {number} diffPct
 * @property {string} sourceSrc
 * @property {string} targetSrc
 * @property {string} diffSrc
 * @property {string} [sourceUrl]
 * @property {string} [targetUrl]
 */

/**
 * @param {DiffResult[]} results
 * @param {string} outDir  directory to write index.html + styles.css into
 */
function buildReport(results, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  // Kept so the folder still matches earlier runs; the page itself is self-contained.
  if (fs.existsSync(CSS_SRC)) fs.copyFileSync(CSS_SRC, path.join(outDir, 'styles.css'));
  const htmlPath = path.join(outDir, 'index.html');
  fs.writeFileSync(htmlPath, buildHTML(results));
  return htmlPath;
}

/** @param {string} value */
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c] ?? c));
}

/** @param {string} slug */
function prettyPageName(slug) {
  return slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** @param {string | undefined} url */
function hostOf(url) {
  try { return new URL(url ?? '').host; } catch { return url ?? ''; }
}

/** @param {DiffResult} r */
function isPass(r) {
  return r.diffPct < PASS_BELOW_PCT;
}

/** @template T @param {T[]} values @returns {T[]} */
function unique(values) {
  return [...new Set(values)];
}

/** @param {string[]} values @param {string[]} order */
function sortBy(values, order) {
  return [...values].sort((a, b) => {
    const ia = order.indexOf(a), ib = order.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });
}

/** @param {string} value */
function anchor(value) {
  return value.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
}

/** @param {DiffResult} r */
function tileId(r) {
  return `t-${anchor(r.page)}-${anchor(r.viewport)}-${anchor(r.browser)}`;
}

/** @param {DiffResult[]} results */
function buildHTML(results) {
  const total = results.length;
  const failedResults = results.filter((r) => !isPass(r));
  const failed = failedResults.length;
  const passed = total - failed;
  const pages = unique(results.map((r) => r.page));
  const failedPageCount = pages.filter((page) => results.some((r) => r.page === page && !isPass(r))).length;
  const browsers = sortBy(unique(results.map((r) => r.browser)), BROWSER_ORDER);
  const viewports = sortBy(unique(results.map((r) => r.viewport)), VIEWPORT_ORDER);
  const date = new Date().toLocaleString();

  const headline = failed === 0
    ? `Good news: all ${total} comparisons match. The new site looks the same as the original on every page, browser and screen size.`
    : `${failed} of ${total} comparisons need a look. The new site differs from the original in the places listed below.`;

  const needsList = failed === 0 ? '' : `
    <section class="needs" aria-labelledby="needs-title">
      <h2 id="needs-title">Needs a look (${failed})</h2>
      <ul>
        ${failedResults.map((r) => `<li>
          <a href="#${tileId(r)}">${escapeHtml(prettyPageName(r.page))} · ${escapeHtml(prettyPageName(r.viewport))} · ${escapeHtml(r.browser)}</a>
          <span class="muted">${r.diffPct.toFixed(2)}% of the page is different</span>
        </li>`).join('')}
      </ul>
    </section>`;

  const cards = pages.map((page, i) => pageCardHtml(page, results.filter((r) => r.page === page), browsers, viewports, i)).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Visual Comparison Report</title>
<style>${CSS}</style>
</head>
<body>
<main class="wrap">
  <header class="top">
    <h1>Visual Comparison Report</h1>
    <p class="muted">Created ${escapeHtml(date)} · Compared in ${escapeHtml(browsers.join(', ') || 'no browsers')} at ${escapeHtml(viewports.map((v) => prettyPageName(v)).join(', ') || 'no screen sizes')}</p>
  </header>

  <section class="summary ${failed ? 'summary-fail' : 'summary-pass'}">
    <p class="headline">${escapeHtml(headline)}</p>
    <div class="counts">
      <div class="count ok"><b>${passed}</b><span>Match</span></div>
      <div class="count bad"><b>${failed}</b><span>Differ</span></div>
      <div class="count"><b>${pages.length}</b><span>Pages</span></div>
      <div class="count"><b>${total}</b><span>Comparisons</span></div>
    </div>
  </section>

  ${needsList}

  <section class="help">
    <h2>How to read this</h2>
    <div class="help-grid">
      <div><span class="pill ok">Match</span><p>The two sites look the same. Less than ${PASS_BELOW_PCT}% of the page is different.</p></div>
      <div><span class="pill bad">Differ</span><p>${PASS_BELOW_PCT}% or more of the page is different. Open the <b>Differences</b> tab to see where.</p></div>
      <div><span class="pill">Tabs</span><p><b>Original</b> is the old site. <b>New</b> is the new site. <b>Differences</b> highlights what changed.</p></div>
    </div>
  </section>

  <noscript><p class="notice">JavaScript is turned off in this browser, so the filter buttons and search do not work. Every page is still shown below.</p></noscript>

  <section class="toolbar" aria-label="Filter and search">
    <div class="filters" role="group" aria-label="Show">
      <button type="button" class="filter active" data-filter="all" aria-pressed="true">Show all pages <span class="badge">${pages.length}</span></button>
      <button type="button" class="filter" data-filter="fail" aria-pressed="false">Only pages that differ <span class="badge">${failedPageCount}</span></button>
      <button type="button" class="filter" data-filter="pass" aria-pressed="false">Only pages that match <span class="badge">${pages.length - failedPageCount}</span></button>
    </div>
    <input id="search" type="search" placeholder="Search by page name" autocomplete="off" aria-label="Search by page name">
  </section>
  <p class="status" id="status" role="status" aria-live="polite">Showing all ${pages.length} pages.</p>

  <p class="empty" id="no-results" hidden>No pages match your search.</p>
  ${cards || '<p>No comparisons were found.</p>'}

  <footer class="muted">Pixel tolerance: 10% per pixel. A page is marked “Differ” when 0.5% or more of its pixels change.</footer>
</main>
<script>${SCRIPT}</script>
</body>
</html>`;
}

/**
 * @param {string} page
 * @param {DiffResult[]} pageResults
 * @param {string[]} browsers
 * @param {string[]} viewports
 * @param {number} index
 */
function pageCardHtml(page, pageResults, browsers, viewports, index) {
  const name = prettyPageName(page);
  const sample = pageResults[0];
  const failedCount = pageResults.filter((r) => !isPass(r)).length;
  const total = pageResults.length;
  const status = failedCount === 0 ? 'pass' : 'fail';
  const statusText = failedCount === 0 ? 'All match' : `${failedCount} to review`;

  const sections = viewports.map((vp) => {
    const own = browsers.map((b) => pageResults.find((r) => r.viewport === vp && r.browser === b));
    const vpFailed = own.some((r) => r && !isPass(r));
    const size = VIEWPORT_SIZES[vp] ? `<span class="muted">${VIEWPORT_SIZES[vp]}</span>` : '';
    const tiles = browsers.map((b, i) => tileHtml(b, own[i], name)).join('');
    return `<div class="vp">
        <h3>${escapeHtml(prettyPageName(vp))} ${size} <span class="pill small ${vpFailed ? 'bad' : 'ok'}">${vpFailed ? 'Differ' : 'Match'}</span></h3>
        <div class="tiles">${tiles}</div>
      </div>`;
  }).join('');

  return `<details class="card card-${status}" id="page-${index}" data-status="${status}" data-label="${escapeHtml(`${name} ${page} ${hostOf(sample.targetUrl)}`.toLowerCase())}"${status === 'fail' ? ' open' : ''}>
    <summary class="card-head">
      <span class="pill ${status === 'pass' ? 'ok' : 'bad'}">${statusText}</span>
      <span class="card-title">
        <span class="card-name">${escapeHtml(name)}</span>
        <span class="muted">${escapeHtml(hostOf(sample.targetUrl))}</span>
      </span>
      <span class="card-count">${total - failedCount} of ${total} match</span>
    </summary>
    <div class="card-body">
      <div class="urls">
        <div><span class="k">Original site</span>${link(sample.sourceUrl)}</div>
        <div><span class="k">New site</span>${link(sample.targetUrl)}</div>
      </div>
      ${sections}
    </div>
  </details>`;
}

/**
 * One browser at one screen size. Closed by default; opens to three tabs.
 * @param {string} browser
 * @param {DiffResult | undefined} r
 * @param {string} name
 */
function tileHtml(browser, r, name) {
  if (!r) {
    return `<div class="tile tile-na">
        <div class="tile-top"><span class="browser">${escapeHtml(browser)}</span><span class="pill small none">Not run</span></div>
        <p class="muted">This browser was not compared for this screen size.</p>
      </div>`;
  }
  const pass = isPass(r);
  const id = tileId(r);
  const pct = r.diffPct.toFixed(2);
  const sentence = pass
    ? `The new site matches the original here. Only ${pct}% of the page is different, which is within the allowed 0.5%.`
    : `The new site differs from the original here. ${pct}% of the page is different, and the limit is 0.5%. Open the Differences tab to see where.`;
  const counts = `${r.diffPixels.toLocaleString()} of ${r.totalPixels.toLocaleString()} pixels differ`;

  return `<details class="tile tile-${pass ? 'pass' : 'fail'}" id="${id}">
      <summary class="tile-top">
        <span class="browser">${escapeHtml(browser)}</span>
        <span class="pill small ${pass ? 'ok' : 'bad'}">${pass ? 'Match' : 'Differ'}</span>
        <span class="tile-pct">${pct}% different</span>
        <span class="tile-open">View</span>
      </summary>
      <div class="tile-body">
        <p class="plain">${escapeHtml(sentence)}</p>
        <div class="tabs">
          <input type="radio" id="${id}-a" name="${id}" checked>
          <input type="radio" id="${id}-b" name="${id}">
          <input type="radio" id="${id}-c" name="${id}">
          <div class="tab-bar" role="tablist">
            <label for="${id}-a" class="tab">Original</label>
            <label for="${id}-b" class="tab">New</label>
            <label for="${id}-c" class="tab">Differences</label>
          </div>
          <figure class="panel panel-a"><img src="${r.sourceSrc}" loading="lazy" alt="Original site, ${escapeHtml(browser)}, ${escapeHtml(name)}"><figcaption class="muted">${counts}</figcaption></figure>
          <figure class="panel panel-b"><img src="${r.targetSrc}" loading="lazy" alt="New site, ${escapeHtml(browser)}, ${escapeHtml(name)}"><figcaption class="muted">Click the image to enlarge it.</figcaption></figure>
          <figure class="panel panel-c"><img src="${r.diffSrc}" loading="lazy" alt="Differences, ${escapeHtml(browser)}, ${escapeHtml(name)}"><figcaption class="muted">Highlighted areas are where the two sites differ.</figcaption></figure>
        </div>
      </div>
    </details>`;
}

/** @param {string | undefined} url */
function link(url) {
  return url ? `<a class="link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>` : '<span class="muted">Not available</span>';
}

const CSS = `
  :root { --bg:#0b1630; --card:#14264a; --card2:#1a3158; --line:rgba(255,255,255,.14); --text:#f0f4ff; --muted:#b4c2e0; --ok:#5cf07a; --ok-bg:rgba(92,240,122,.14); --bad:#ff7b7b; --bad-bg:rgba(255,123,123,.16); --none:#b4c2e0; --link:#9cc6ff; --focus:#ffd166; }
  * { box-sizing:border-box; }
  [hidden] { display:none !important; }
  body { margin:0; background:var(--bg); color:var(--text); font-family:"Segoe UI", Arial, sans-serif; font-size:16px; line-height:1.5; }
  .wrap { max-width:1100px; margin:0 auto; padding:28px 20px 56px; }
  h1 { margin:0; font-size:30px; }
  h2 { font-size:20px; margin:0 0 10px; }
  h3 { font-size:17px; margin:18px 0 10px; display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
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
  .help { background:var(--card); border-radius:14px; padding:18px 22px; margin-bottom:20px; border:1px solid var(--line); }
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
  .filter:focus-visible, #search:focus, summary:focus-visible, .tab:focus-visible, a:focus-visible { outline:3px solid var(--focus); outline-offset:2px; }
  .pill { display:inline-block; font-size:14px; font-weight:700; padding:4px 12px; border-radius:999px; white-space:nowrap; }
  .pill.small { font-size:12px; padding:2px 9px; }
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
  .urls { display:grid; grid-template-columns:repeat(auto-fit, minmax(280px,1fr)); gap:12px; margin:16px 0 4px; }
  .urls > div { background:var(--card2); border-radius:10px; padding:12px 14px; }
  .k { display:block; color:var(--muted); font-size:13px; font-weight:700; text-transform:uppercase; letter-spacing:.05em; margin-bottom:4px; }
  .link { color:var(--link); word-break:break-all; font-size:15px; }
  .vp { margin-top:8px; }
  .tiles { display:grid; grid-template-columns:repeat(auto-fit, minmax(240px,1fr)); gap:12px; }
  .tile { background:var(--card2); border-radius:12px; border:1px solid var(--line); overflow:hidden; }
  .tile-pass { border-top:4px solid var(--ok); }
  .tile-fail { border-top:4px solid var(--bad); }
  .tile-na { border-top:4px dashed var(--none); padding:14px; }
  .tile-top { display:flex; flex-wrap:wrap; align-items:center; gap:8px 10px; padding:14px 16px; cursor:pointer; list-style:none; }
  .tile-top::-webkit-details-marker { display:none; }
  .browser { font-size:17px; font-weight:700; }
  .tile-pct { color:var(--muted); font-size:14px; width:100%; }
  .tile-open { margin-left:auto; color:var(--link); font-weight:600; font-size:14px; }
  .tile[open] .tile-open::after { content:" ▲"; }
  .tile:not([open]) .tile-open::after { content:" ▼"; }
  .tile-body { padding:0 14px 16px; }
  .plain { font-size:15px; margin:4px 0 12px; }
  .tabs { position:relative; }
  .tabs input[type=radio] { position:absolute; opacity:0; pointer-events:none; }
  .tab-bar { display:flex; gap:6px; flex-wrap:wrap; margin-bottom:10px; }
  .tab { font-size:14px; font-weight:700; padding:8px 14px; border-radius:999px; border:1px solid var(--line); background:var(--card); cursor:pointer; }
  .panel { display:none; margin:0; }
  .panel img { display:block; width:100%; height:auto; max-height:460px; object-fit:contain; object-position:top; background:#fff; border-radius:10px; cursor:zoom-in; }
  .panel img.zoomed { position:fixed; inset:0; width:100vw; height:100vh; max-height:none; object-fit:contain; background:#000; z-index:10; cursor:zoom-out; border-radius:0; }
  .panel figcaption { font-size:14px; padding-top:6px; }
  .tabs input[type=radio]:nth-of-type(1):checked ~ .tab-bar label[for$="-a"],
  .tabs input[type=radio]:nth-of-type(2):checked ~ .tab-bar label[for$="-b"],
  .tabs input[type=radio]:nth-of-type(3):checked ~ .tab-bar label[for$="-c"] { background:var(--text); color:var(--bg); border-color:var(--text); }
  .tabs input[type=radio]:nth-of-type(1):checked ~ .panel-a,
  .tabs input[type=radio]:nth-of-type(2):checked ~ .panel-b,
  .tabs input[type=radio]:nth-of-type(3):checked ~ .panel-c { display:block; }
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
    var showFail = mode === 'fail';
    var showPass = mode === 'pass';
    var pagesShown = 0;
    var comparisonsShown = 0;

    cards.forEach(function (card) {
      var statusOk = mode === 'all' || card.getAttribute('data-status') === (showFail ? 'fail' : 'pass');
      var textOk = !query || card.getAttribute('data-label').indexOf(query) !== -1;
      var show = statusOk && textOk;
      card.hidden = !show;
      if (!show) return;
      pagesShown += 1;

      // In "differ" mode, matching comparisons are hidden inside each page
      card.querySelectorAll('.tile').forEach(function (tile) {
        var hideTile = (showFail && !tile.classList.contains('tile-fail')) || (showPass && !tile.classList.contains('tile-pass'));
        tile.hidden = hideTile;
        if (!hideTile) comparisonsShown += 1;
      });
      // Hide a screen-size heading when every comparison under it is hidden
      card.querySelectorAll('.vp').forEach(function (vp) {
        vp.hidden = !vp.querySelector('.tile:not([hidden])');
      });
    });

    noResults.hidden = pagesShown > 0;

    var text = showFail
      ? 'Showing ' + plural(pagesShown, 'page') + ' that differ, with ' + plural(comparisonsShown, 'differing comparison') + '. Matching comparisons are hidden.'
      : showPass
        ? 'Showing ' + plural(pagesShown, 'page') + ' that match, with ' + plural(comparisonsShown, 'matching comparison') + '. Differing comparisons are hidden.'
        : 'Showing all ' + plural(pagesShown, 'page') + ' and ' + plural(comparisonsShown, 'comparison') + '.';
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

  // Open a page or comparison when its link in "Needs a look" is clicked
  function openFromHash() {
    var id = location.hash.slice(1);
    var target = id ? document.getElementById(id) : null;
    if (!target) return;
    if (target.closest('[hidden]')) {
      search.value = '';
      setMode('all');
    }
    var card = target.closest('.card');
    if (card) card.open = true;
    if (target.tagName === 'DETAILS') target.open = true;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  window.addEventListener('hashchange', openFromHash);

  document.querySelectorAll('.panel img').forEach(function (img) {
    img.addEventListener('click', function () { img.classList.toggle('zoomed'); });
  });

  apply();
})();
`;

module.exports = { buildReport };
