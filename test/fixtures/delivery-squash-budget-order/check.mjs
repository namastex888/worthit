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
  assert.equal(unknown.reason, 'rewritten_or_unproven_merge');
  assert.ok(!calls.some(c => c.endpoint.includes('/42/commits?')), 'squash commit list was requested');
}

// Two requests for the squash plus the full merge proof, including the empty final pages.
test('GitHub squash leaves nine requests for the merge', () => checkBudget('github', 11));
test('GitLab squash leaves thirteen requests for the merge', () => checkBudget('gitlab', 15));

for (const forge of ['github', 'gitlab']) {
  test(`${forge} links squash usage with spare budget`, async () => {
    const { records, physical } = await scenario(forge, { numbers: [42, 41], squashNumber: 42 });
    const squash = records.find(r => r.number === 42);
    assert.equal(squash.completeness.commits, true);
    assert.deepEqual(squash.commits, [{ sha: squash.head_sha }]);

    const row = { hour: '2026-11-12T13', project: squash.project, branch: 'feat/example-42',
      provider: 'codex', model: 'model-a', usd: 20, cost_complete: true };
    const { deliveries, coverage } = buildDelivery([row], { delivery_evidence: records, project_prs: physical, coverage: { prs: true } },
      { machines: true, projectFloor: false, start: Date.parse(opened), end: Date.parse(at) + 1 });
    const delivery = deliveries.find(d => d.root === squash.key);
    assert.equal(delivery.implementation_api_value_usd, row.usd);
    assert.equal(delivery.lead_model, row.model);
    assert.equal(delivery.cost_floor, false);
    assert.equal(delivery.first_pass.state, 'unknown');
    assert.equal(delivery.first_pass.reason, 'rewritten_or_unproven_merge');
    assert.equal(coverage.linked_prs, 1);
    assert.deepEqual(coverage.forges.find(f => f.host === squash.host).commits, { complete: true, reasons: [] });
  });
}
