import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDelivery, openedSignal } from '../../../src/delivery-models.mjs';
import { at, opened, scenario } from '../../support/delivery-forges.mjs';

async function checkBudget(forge, maxRequests) {
  const { records, calls } = await scenario(forge, {
    numbers: [42, 41], squashNumber: 42, budgets: { maxRequests },
  });
  const squash = records.find(r => r.number === 42);
  const merge = records.find(r => r.number === 41);
  const firstPass = openedSignal(merge);
  assert.equal(firstPass.state, 'first_try', firstPass.reason);
  const unknown = openedSignal(squash);
  assert.equal(unknown.state, 'unknown');
  assert.ok(squash.reasons.includes('rewritten_or_unproven_merge'));
  assert.ok(squash.reasons.includes('request_budget'));
  assert.equal(calls.length, maxRequests);
  assert.ok(!calls.some(c => c.endpoint.includes('/42/commits?')), 'squash commit list was requested');
}

// Two requests for the squash plus the full merge proof, including the empty final pages.
test('GitHub squash leaves nine requests for the merge', () => checkBudget('github', 11));
test('GitLab squash leaves thirteen requests for the merge', () => checkBudget('gitlab', 15));

async function checkLinkage(forge, options, reason) {
  const { records, physical } = await scenario(forge, { numbers: [42, 41], ...options });
  const pr = records.find(r => r.number === 42);
  assert.equal(pr.completeness.commits, true);
  assert.deepEqual(pr.commits, [{ sha: pr.head_sha }]);

  const row = { hour: '2026-11-12T13', project: pr.project, branch: 'feat/example-42',
    provider: 'codex', model: 'model-a', usd: 20, cost_complete: true };
  const { deliveries, coverage } = buildDelivery([row], { delivery_evidence: records, project_prs: physical, coverage: { prs: true } },
    { machines: true, projectFloor: false, start: Date.parse(opened), end: Date.parse(at) + 1 });
  const delivery = deliveries.find(d => d.root === pr.key);
  assert.equal(delivery.implementation_api_value_usd, row.usd);
  assert.equal(delivery.lead_model, row.model);
  assert.equal(delivery.cost_floor, false);
  assert.equal(delivery.first_pass.state, 'unknown');
  assert.equal(delivery.first_pass.reason, reason);
  assert.equal(coverage.linked_prs, 1);
  assert.deepEqual(coverage.forges.find(f => f.host === pr.host).commits, { complete: true, reasons: [] });
}

for (const forge of ['github', 'gitlab']) {
  test(`${forge} links squash usage with spare budget`, () =>
    checkLinkage(forge, { squashNumber: 42 }, 'rewritten_or_unproven_merge'));
  test(`${forge} links usage with spare budget and no merge SHA`, () =>
    checkLinkage(forge, { noMerge: true }, 'missing_sha'));
}

// #229: the merge read and the later commit-list read fail with the same reason; the record says it once.
test('a reason that both reads give appears once', async () => {
  const { records } = await scenario('github', { numbers: [42], fail: '/commits' });
  assert.deepEqual(records[0].reasons, ['request_failed']);
});
