import assert from 'node:assert/strict';
import { walk, rows, patch, title, filename } from '../../support/pr-evidence.mjs';

await walk([1]);
const [row] = rows();
for (const marker of [filename, patch, title]) assert.ok(!JSON.stringify(row).includes(marker));
assert.deepEqual(JSON.parse(row.commits), [row.head_sha]);
const [commit] = JSON.parse(row.lineage);
assert.equal(commit.material, true);
assert.deepEqual(Object.keys(commit).sort(), ['base_integration', 'committed_at', 'material', 'parents', 'sha']);
