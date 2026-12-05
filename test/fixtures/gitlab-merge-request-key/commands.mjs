// Synthetic source answers for issue #176, read from the case's spec (FIXTURE_SPEC). Every call is recorded; an unknown call exits 86.
import fs from 'node:fs';
const [command, ...args] = process.argv.slice(2), env = process.env, line = args.join(' ');
const spec = JSON.parse(fs.readFileSync(env.FIXTURE_SPEC, 'utf8'));
fs.appendFileSync(env.FIXTURE_TRACE, JSON.stringify({ command, args }) + '\n');
const unexpected = () => { fs.appendFileSync(env.FIXTURE_TRACE, '"unexpected"\n'); process.exit(86); };
if (command === 'usagemeter') {
  if (line === 'sync --no-publish --budget-secs 20') process.exit(0);
  if (line !== 'status') unexpected();
  console.log(JSON.stringify({ version: 'fixture', state_dir: env.METER_STATE_DIR, pending_bytes: 0, pending_files: 0 }));
} else if (command === 'gh') {
  if (line === 'auth status --hostname github.com') {
    if (!spec.gh) { console.error('You are not logged into any GitHub hosts. Run gh auth login.'); process.exit(1); }
    console.log('github.com\n  ✓ Logged in to github.com account coder-a (keyring)\n  - Active account: true');
    process.exit(0);
  }
  // gh search: rows as [repository, number], as the collector's -q template prints them (tab-separated).
  if (spec.gh && args[0] === 'api' && args[1] === '-X' && args[2] === 'GET' && args[3] === 'search/issues') {
    console.log(`#page\t${spec.gh.length}\tfalse`);   // each page's total_count and incomplete_results come first
    for (const [repo, n] of spec.gh) console.log([`https://api.github.com/repos/${repo}`, n, spec.at, 'fix: synthetic pull request'].join('\t'));
    process.exit(0);
  }
  if (args[0] === 'api' && /^repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(args[1] || '')) process.exit(1); // delivery metadata: unavailable
  unexpected();
} else if (command === 'glab') {
  const hosts = Object.keys(spec.glab || {});
  if (line === 'auth status') {
    if (!hosts.length) {
      process.stderr.write('  No GitLab instances have been authenticated with glab; run `glab auth login` to authenticate.\n');
      process.exit(1);
    }
    for (const host of hosts) process.stderr.write(`${host}\n  ✓ Logged in to ${host} as coder-a (keyring)\n  ✓ Token found in operating system keyring: ****\n`);
    process.exit(0);
  }
  if (args[0] !== 'api' || args[1] !== '--hostname') unexpected();
  // Delivery metadata, on any host (also with glab logged out): unavailable. The trace records where it was asked.
  if (/^projects\/[^/]+\/merge_requests\/\d+$/.test(args[3] || '')) process.exit(1);
  if (!hosts.includes(args[2])) unexpected();
  if (!(args[3] || '').startsWith('merge_requests?scope=created_by_me&state=merged&updated_after=')) unexpected();
  console.log(JSON.stringify(spec.glab[args[2]]));
} else if (command === 'tea') {
  if (!spec.tea) unexpected();
  if (line === 'login list --output json') { console.log(JSON.stringify([{ name: 'fixture', url: spec.tea.url, user: 'coder-b' }])); process.exit(0); }
  if (args[0] !== 'api' || args[1] !== '-i' || !(args[2] || '').startsWith('/repos/issues/search?type=pulls&state=closed&created=true&since=')) unexpected();
  console.error('HTTP/1.1 200 OK');
  console.log(JSON.stringify(spec.tea.pulls));
} else unexpected();
