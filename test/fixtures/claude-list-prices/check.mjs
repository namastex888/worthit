import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourceCase } from '../../support/source-case.mjs';

const folder = path.dirname(fileURLToPath(import.meta.url));
sourceCase(folder, ({ cli, query, home, expected }) => {
  // Add synthetic requests to a session that the fixture meter observed.
  const requests = [
    ['claude-opus-4-5-20251101', 0],
    ['claude-sonnet-5-5-2026-09-28', 0],
    ['claude-opus-4-8', 0],
    ['claude-fable-5-2[1m]', 250000],
    ['claude-haiku-5-5[1m]', 0],
    ['claude-haiku-5-5[1m]', 200000],
  ];
  const log = requests.map(([model, input_tokens], i) => JSON.stringify({
    timestamp: '2026-11-11T12:30:00Z', sessionId: 'box-a-current-1', requestId: `price-${i}`,
    message: { id: `price-${i}`, model, usage: { input_tokens, output_tokens: 100000 } },
  }));
  fs.writeFileSync(path.join(home, '.claude/projects/example/prices.jsonl'), log.join('\n') + '\n');
  const data = cli();
  const plan = data.plans.find(p => p.key === 'claude');
  assert.equal(plan.has_unpriced, false);
  assert.equal(plan.proof, 'measured');
  const rows = query("SELECT model, api_usd, has_unpriced FROM day_model WHERE day='2026-11-11' AND provider='claude'");
  for (const [model, usd] of Object.entries(expected.get('by_model'))) {
    assert.deepEqual(rows.find(row => row.model === model), { model, api_usd: usd, has_unpriced: 0 });
  }
});
