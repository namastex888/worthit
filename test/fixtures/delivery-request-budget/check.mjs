import assert from 'node:assert/strict';
import { collectDeliveryEvidence } from '../../../src/delivery-forges.mjs';
import { buildDelivery } from '../../../src/delivery-models.mjs';

const start = Date.parse('2026-11-07T12:00:00Z'), end = start + 7 * 864e5;
const project = 'github.com/acme/app-api';
const sha = n => n.toString(16).padStart(40, '0');
const windowSize = 160;
// Two older PRs arrive first. The PR at the exclusive end is also outside the window.
const times = [start - 2, start - 1, end, ...Array.from({ length: windowSize }, (_, i) => start + i * 60000)];
const physical = times.map((merged_ms, i) => ({ key: project + '#' + (i + 1), merged_ms }));
const newestFirst = physical.slice(3).reverse().map(p => p.key);

async function checkBudget(maxRequests) {
  const limit = maxRequests ?? 1200;
  const expectedKnown = Math.floor(limit / 8);
  const requests = [], pulls = [], audit = [];
  // Each PR has its own base, head and merge. Even an ordinary one-commit PR needs eight requests.
  const run = async (_cli, args) => {
    const endpoint = args.at(-1);
    requests.push(endpoint);
    const url = new URL('https://fixture.example/' + endpoint);
    const page = Number(url.searchParams.get('page'));
    const pull = url.pathname.match(/\/pulls\/(\d+)(\/commits)?$/);
    let value;
    if (pull) {
      const number = Number(pull[1]), head = sha(3 * number + 1);
      if (pull[2]) value = page === 1 ? [{ sha: head }] : [];
      else {
        pulls.push(project + '#' + number);
        const merged = times[number - 1];
        value = { number, title: 'feat: synthetic delivery', created_at: new Date(merged - 1000).toISOString(),
          merged_at: new Date(merged).toISOString(), head: { sha: head, ref: 'feat/example-' + number, repo: { full_name: 'acme/app-api' } },
          commits: 1, merge_commit_sha: sha(3 * number + 2) };
      }
    } else if (url.pathname.includes('/compare/')) value = { status: 'behind' };
    else {
      const id = url.pathname.split('/').at(-1), n = parseInt(id, 16), number = Math.floor(n / 3);
      const parents = n % 3 === 2 ? [sha(3 * number), sha(3 * number + 1)] : [sha(3 * number)];
      value = { sha: id, parents: parents.map(sha => ({ sha })), commit: { committer: { date: new Date(times[number - 1] - 2000).toISOString() } },
        files: page <= 1 ? [{ filename: 'src/app.mjs', status: 'modified' }] : [] };
    }
    return { code: 0, out: JSON.stringify(value) };
  };
  const records = await collectDeliveryEvidence(physical, { start, end, run, audit: (...entry) => audit.push(entry), maxRequests });
  const { deliveries } = buildDelivery([], { project_prs: physical, delivery_evidence: records, coverage: { prs: true } }, { start, end, machines: true });
  const known = deliveries.filter(d => d.first_pass.state === 'first_try');
  const unknown = deliveries.filter(d => d.first_pass.state === 'unknown' && d.first_pass.reason === 'request_budget');
  console.log(`delivery request budget (${maxRequests ?? 'default'}): ${requests.length} requests, ${known.length}/${windowSize} first_try, ${unknown.length} request_budget`);
  assert.equal(deliveries.length, windowSize);
  assert.equal(requests.length, limit, 'the fixture exhausts the budget');
  assert.deepEqual(pulls, newestFirst.slice(0, Math.ceil(limit / 8)), 'request in-window PRs newest first');
  assert.deepEqual(new Set(known.map(d => d.root)), new Set(newestFirst.slice(0, expectedKnown)), 'newest PRs get a known first pass');
  assert.deepEqual(new Set(unknown.map(d => d.root)), new Set(newestFirst.slice(expectedKnown)), 'only the oldest PRs report request_budget');
  assert.equal(audit.filter(([kind]) => kind === 'net').length, requests.length);
  assert.deepEqual(audit.filter(([kind]) => kind === 'note'), [
    ['note', `delivery metadata: 0 records from cache (0 revalidated), ${pulls.length} from network, ${physical.length - pulls.length} not read (request_budget); used ${requests.length} of ${limit} requests (${windowSize} in-window PRs)`],
  ]);
}
await checkBudget();
await checkBudget(8 * (windowSize - 1) + 5); // Exhaust the run partway through the oldest in-window PR.
