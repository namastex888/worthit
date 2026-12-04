// Synthetic source answers for issue #176. Every call is recorded; an unknown call exits 86.
import fs from 'node:fs';
const [command, ...args] = process.argv.slice(2), env = process.env, line = args.join(' ');
fs.appendFileSync(env.FIXTURE_TRACE, JSON.stringify({ command, args }) + '\n');
const unexpected = () => { fs.appendFileSync(env.FIXTURE_TRACE, '"unexpected"\n'); process.exit(86); };
if (command === 'usagemeter') {
  if (line === 'sync --no-publish --budget-secs 20') process.exit(0);
  if (line !== 'status') unexpected();
  console.log(JSON.stringify({ version: 'fixture', state_dir: env.METER_STATE_DIR, pending_bytes: 0, pending_files: 0 }));
} else if (command === 'gh') {
  if (line === 'auth status --hostname github.com') { console.error('You are not logged into any GitHub hosts. Run gh auth login.'); process.exit(1); }
  if (args[0] === 'api' && /^repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(args[1] || '')) process.exit(1); // delivery metadata: unavailable
  unexpected();
} else if (command === 'glab') {
  if (line === 'auth status') {
    process.stderr.write('gitlab.example.test\n  ✓ Logged in to gitlab.example.test as coder-a (keyring)\n  ✓ Token found in operating system keyring: ****\n');
    process.exit(0);
  }
  if (args[0] !== 'api' || args[1] !== '--hostname' || args[2] !== 'gitlab.example.test') unexpected();
  if (/^projects\/[^/]+\/merge_requests\/\d+/.test(args[3] || '')) process.exit(1); // delivery metadata: unavailable
  if (!(args[3] || '').startsWith('merge_requests?scope=created_by_me&state=merged&updated_after=')) unexpected();
  // One merged merge request; the usagemeter store holds the same one as a bare number.
  console.log(JSON.stringify([{ merged_at: '2026-11-10T15:00:00Z', references: { full: 'group/project!5' }, title: 'feat: synthetic merge request' }]));
} else unexpected();
