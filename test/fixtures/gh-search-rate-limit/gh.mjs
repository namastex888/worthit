// Stub gh for #185: answers the search API from test/sources/pull-requests.json and, past FIXTURE_LIMIT.after
// search calls, answers 403 with GitHub's rate-limit headers. Headers are printed only under -i, as gh api does.
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2), env = process.env;
fs.appendFileSync(env.FIXTURE_TRACE, JSON.stringify({ command: 'gh', args }) + '\n');
const accounts = JSON.parse(env.FIXTURE_ACCOUNTS);
const head = (status, headers) => {
  if (!args.includes('-i') && !args.includes('--include')) return;
  process.stdout.write(`HTTP/2.0 ${status}\r\n${Object.entries(headers).sort().map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`);
};
if (args.join(' ') === 'auth status --hostname github.com') {
  for (const [i, account] of accounts.entries()) console.log(`Logged in to github.com account ${account}\n  - Active account: ${i === 0}`);
} else if (args[0] === 'api' && args.includes('search/issues')) {
  const counter = path.join(env.FIXTURE_TMP, 'search-count'), n = (+(fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8') : 0)) + 1;
  fs.writeFileSync(counter, String(n));
  const limit = JSON.parse(env.FIXTURE_LIMIT || '{}'), reset = Math.floor(Date.now() / 1000) + (limit.resetIn ?? 30);
  if (limit.after != null && n > limit.after && (limit.always || n === limit.after + 1)) {
    head('403 Forbidden', { 'Content-Type': 'application/json; charset=utf-8', 'X-Ratelimit-Limit': '30', 'X-Ratelimit-Remaining': '0',
      'X-Ratelimit-Reset': String(reset), 'X-Ratelimit-Resource': 'search', ...(limit.retryAfter ? { 'Retry-After': limit.retryAfter } : {}) });
    console.log(JSON.stringify({ message: 'API rate limit exceeded for user ID 1.', documentation_url: 'https://docs.github.com/rest/overview/rate-limits-for-the-rest-api', status: '403' }));
    console.error('gh: API rate limit exceeded for user ID 1. (HTTP 403)');
    process.exit(1);
  }
  const query = args.find(a => a.startsWith('q=')) || '', author = /author:(\S+)/.exec(query)?.[1], range = /merged:(\S+)\.\.(\S+)/.exec(query);
  if (!range || !accounts.includes(author)) { console.error('unexpected fixture code-host query'); process.exit(86); }
  head('200 OK', { 'Content-Type': 'application/json; charset=utf-8', 'X-Ratelimit-Limit': '30', 'X-Ratelimit-Remaining': String(Math.max(0, 30 - n)),
    'X-Ratelimit-Reset': String(reset), 'X-Ratelimit-Resource': 'search' });
  const rows = JSON.parse(fs.readFileSync(path.join(env.FIXTURE_SOURCES, 'pull-requests.json'), 'utf8'));
  for (const r of rows) if (r.author === author && r.merged_at >= range[1] && r.merged_at <= range[2]) console.log(`https://api.github.com/repos/example-lab/${r.repo}\t${r.number}\t${r.merged_at}\t${r.title}`);
} else if (args[0] === 'api' && /^repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(args[1] || '')) {
  process.exit(1);   // no delivery metadata in this fixture, and no live request
} else { console.error('unexpected fixture gh command'); process.exit(86); }
