// Stub gh for #185: answers the search API from test/sources/pull-requests.json (plus FIXTURE_EXTRA rows) page by page,
// as `gh api --paginate -i -q <filter>` prints it: each page's status line and headers, then that page's filtered body.
// When the collector's filter asks for total_count, each page body starts with the line the filter prints for it
// (#page, total_count, incomplete_results); an older filter that drops them gets item rows only.
// FIXTURE_LIMIT: past `after` search calls, answer 403 (or `status` 429) with GitHub's rate-limit headers
// (`remaining`, default 0; `always`: every later call; `then`: what the call after that one answers, 500 or timeout).
// FIXTURE_SEARCH: page size and one fault on the ranges that hold a target row (drop it from the rows, report
// incomplete_results, or report more than 1,000 results), and `meta` on those ranges: `missing-second` leaves the
// #page line off the second page, `extra` adds a fourth field to every #page line.
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2), env = process.env;
fs.appendFileSync(env.FIXTURE_TRACE, JSON.stringify({ command: 'gh', args }) + '\n');
const accounts = JSON.parse(env.FIXTURE_ACCOUNTS);
const head = (status, headers) => {
  if (!args.includes('-i') && !args.includes('--include')) return;
  process.stdout.write(`HTTP/2.0 ${status}\r\n${Object.entries(headers).sort().map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`);
};
const count = name => {
  const file = path.join(env.FIXTURE_TMP, name), n = (+(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : 0)) + 1;
  fs.writeFileSync(file, String(n)); return n;
};
if (args.join(' ') === 'auth status --hostname github.com') {
  for (const [i, account] of accounts.entries()) console.log(`Logged in to github.com account ${account}\n  - Active account: ${i === 0}`);
} else if (args[0] === 'api' && args.includes('search/issues')) {
  const n = count('search-count');
  const limit = JSON.parse(env.FIXTURE_LIMIT || '{}'), reset = Math.floor(Date.now() / 1000) + (limit.resetIn ?? 30);
  const json = { 'Content-Type': 'application/json; charset=utf-8', 'X-Ratelimit-Limit': '30', 'X-Ratelimit-Reset': String(reset), 'X-Ratelimit-Resource': 'search' };
  if (limit.after != null && n > limit.after && (limit.always || n === limit.after + 1)) {
    const status = String(limit.status || 403), message = status === '429' ? 'You have exceeded a secondary rate limit.' : 'API rate limit exceeded for user ID 1.';
    head(status === '429' ? '429 Too Many Requests' : '403 Forbidden', { ...json, 'X-Ratelimit-Remaining': String(limit.remaining ?? 0), ...(limit.retryAfter ? { 'Retry-After': limit.retryAfter } : {}) });
    console.log(JSON.stringify({ message, documentation_url: 'https://docs.github.com/rest/overview/rate-limits-for-the-rest-api', status }));
    console.error(`gh: ${message} (HTTP ${status})`);
    process.exit(1);
  }
  if (limit.then && n === limit.after + 2) {
    if (limit.then === 'timeout') { console.error('gh: request failed: context deadline exceeded'); process.exit(1); }
    head('500 Internal Server Error', { ...json, 'X-Ratelimit-Remaining': '29' });
    console.log(JSON.stringify({ message: 'Server Error', status: '500' }));
    console.error('gh: Server Error (HTTP 500)');
    process.exit(1);
  }
  const query = args.find(a => a.startsWith('q=')) || '', author = /author:(\S+)/.exec(query)?.[1], range = /merged:(\S+)\.\.(\S+)/.exec(query);
  if (!range || !accounts.includes(author)) { console.error('unexpected fixture code-host query'); process.exit(86); }
  const filter = args[args.indexOf('-q') + 1] || '', withTotals = filter.includes('total_count');
  const search = JSON.parse(env.FIXTURE_SEARCH || '{}'), size = search.pageSize || 100;
  const all = [...JSON.parse(fs.readFileSync(path.join(env.FIXTURE_SOURCES, 'pull-requests.json'), 'utf8')), ...JSON.parse(env.FIXTURE_EXTRA || '[]')]
    .filter(r => r.author === author && r.merged_at >= range[1] && r.merged_at <= range[2]);
  let rows = all, total = all.length, incomplete = false;
  const hit = (search.fault || search.meta) && all.some(r => r.number === search.target.number && r.author === search.target.author);
  const meta = hit ? search.meta : null;
  if (hit && (!search.once || count('fault-count') === 1)) {
    if (search.fault === 'drop') rows = all.filter(r => !(r.number === search.target.number && r.author === search.target.author));
    if (search.fault === 'incomplete') incomplete = true;
    if (search.fault === 'capped') total = all.length + 1200;
  }
  const pages = Math.max(1, Math.ceil(rows.length / size));
  for (let p = 0; p < pages; p++) {
    head('200 OK', { ...json, 'X-Ratelimit-Remaining': String(Math.max(0, 30 - n)),
      ...(p + 1 < pages ? { Link: `<https://api.github.com/search/issues?page=${p + 2}>; rel="next"` } : {}) });
    if (withTotals && !(meta === 'missing-second' && p === 1)) console.log(`#page\t${total}\t${incomplete}${meta === 'extra' ? '\textra' : ''}`);
    for (const r of rows.slice(p * size, (p + 1) * size)) console.log(`https://api.github.com/repos/example-lab/${r.repo}\t${r.number}\t${r.merged_at}\t${r.title}`);
  }
} else if (args[0] === 'api' && /^repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(args[1] || '')) {
  process.exit(1);   // no delivery metadata in this fixture, and no live request
} else { console.error('unexpected fixture gh command'); process.exit(86); }
