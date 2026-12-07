import assert from 'node:assert/strict';
import { collectDeliveryEvidence } from '../../../src/delivery-forges.mjs';
import { buildDelivery, openedSignal } from '../../../src/delivery-models.mjs';
import { at, opened, scenario, target } from '../../support/delivery-forges.mjs';
const test = async (name, fn) => { try { await fn(); console.log('case ' + name + ': PASS'); } catch (e) { console.error('case ' + name + ': FAIL'); e.message = name + ': ' + e.message; throw e; } };
for (const forge of ['github', 'gitlab']) {
  await test(`${forge} committer dates pagination and parent proof`, async () => {
    const x = await scenario(forge); assert.equal(openedSignal(x.first).state, 'first_try');
    assert.ok(x.calls.some(c => c.endpoint.includes('/commits?') && c.endpoint.includes('page=2')));
    const later = await scenario(forge, { later: true }); assert.equal(openedSignal(later.first).state, 'not_first_try');
  });
  await test(`${forge} base integration excludes imported base commits`, async () => {
    const x = await scenario(forge, { integration: true }); assert.equal(openedSignal(x.first).state, 'first_try');
    assert.ok(!x.first.lineage.some(c => c.sha === target));
    const unrelated = await scenario(forge, { integration: true, stranger: true }); assert.equal(openedSignal(unrelated.first).state, 'unknown'); assert.ok(unrelated.first.reasons.includes('non_base_merge'));
  });
  await test(`${forge} docs-only after open and unknown timestamps/rewrites`, async () => {
    assert.equal(openedSignal((await scenario(forge, { docs: true })).first).state, 'first_try');
    assert.equal(openedSignal((await scenario(forge, { noTimestamp: true })).first).state, 'unknown');
    assert.equal(openedSignal((await scenario(forge, { rewritten: true })).first).state, 'unknown');
  });
  await test(`${forge} failed page and request budget are explicit unknown`, async () => {
    const x = await scenario(forge, { fail: 'page=2' }); assert.equal(openedSignal(x.first).state, 'unknown'); assert.equal(x.first.completeness.commits, false);
    const budget = await scenario(forge, { budgets: { maxRequests: 1 } }); assert.ok(budget.first.reasons.includes('request_budget'));
  });
  await test(`${forge} recursively resolves closed unmerged predecessor`, async () => {
    const x = await scenario(forge, { chain: true }); assert.equal(x.records.length, 2); assert.equal(x.records[1].merged_ms, null); assert.equal(x.records[1].completeness.metadata, true);
    const missing = await scenario(forge, { chain: true, missingTarget: true }); assert.equal(missing.records[1].completeness.metadata, false);
  });
}
await test('GitHub 250 commits and 3000 files caps never prove absence', async () => {
  const c = await scenario('github', { cap: true }); assert.ok(c.first.reasons.includes('github_commits_cap')); assert.equal(openedSignal(c.first).state, 'unknown');
  const f = await scenario('github', { fileCap: true }); assert.ok(f.first.reasons.includes('github_files_cap')); assert.equal(openedSignal(f.first).state, 'unknown');
});
async function windowDeliveries(options) {
  const { records, physical } = await scenario('github', options);
  return buildDelivery([], { delivery_evidence: records, project_prs: physical, coverage: { prs: true } },
    { machines: true, start: Date.parse(opened), end: Date.parse(at) + 1 }).deliveries;
}
await test('301 independent merged PRs each keep their first pass', async () => {
  // Distinct PRs and branches share immutable commit evidence to stay inside the run's request budget.
  const numbers = Array.from({ length: 301 }, (_, i) => i + 1);
  const deliveries = await windowDeliveries({ numbers });
  assert.equal(deliveries.length, numbers.length);
  for (const d of deliveries) {
    assert.equal(d.members.length, 1);
    assert.equal(d.first_pass.state, 'first_try', `${d.root}: ${d.first_pass.reason}`);
  }
});
await test('only the exhausted predecessor chain reads chain_budget', async () => {
  const predecessor = n => n > 1 && n <= 42 ? n - 1 : null;
  for (const options of [
    { numbers: [42, 43] }, // 41 predecessor hops exceeds the default depth of 40.
    { numbers: [41, 42, 43] }, // Walking from 42 still counts the cached predecessors.
  ]) {
    const deliveries = await windowDeliveries({ ...options, predecessor });
    assert.equal(deliveries.length, 2);
    const limited = deliveries.find(d => d.members.length > 1);
    assert.equal(limited.first_pass.state, 'unknown');
    assert.equal(limited.first_pass.reason, 'chain_budget');
    assert.equal(deliveries.find(d => d.members.length === 1).first_pass.state, 'first_try');
  }
});
await test('GitLab tree inventories include chmod and fail closed at page budget', async () => {
  const x = await scenario('gitlab', { later: true, mode: true }); assert.equal(openedSignal(x.first).state, 'not_first_try');
  assert.ok(x.calls.some(c => c.endpoint.includes('/repository/tree?'))); assert.ok(!x.calls.some(c => c.endpoint.includes('/diff')));
  assert.equal(openedSignal((await scenario('gitlab', { treeFailure: true })).first).state, 'unknown');
  assert.equal(openedSignal((await scenario('gitlab', { compareTimeout: true })).first).state, 'unknown');
  const cap = await scenario('gitlab', { budgets: { maxPages: 1 } }); assert.ok(cap.first.reasons.includes('page_budget'));
});
await test('git off and unsupported Gitea cannot issue metadata network', async () => {
  let n = 0; const opts = { run: async () => { n++; throw new Error('network forbidden'); }, audit: kind => { if (kind === 'net') n++; } };
  assert.equal(await collectDeliveryEvidence([{ key: 'github.com/acme/app-api#1' }], { ...opts, enabled: false }), null);
  const x = await collectDeliveryEvidence([{ key: 'forge.example/acme/app-api#1' }], opts);
  assert.equal(n, 0); assert.ok(x[0].reasons.includes('unsupported_forge'));
});
