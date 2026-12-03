// Exercise the real collector and persistence without bypassing its subprocess statuses.
import fs from 'node:fs';
import { git, buildData, AUDIT } from '../../../src/collect.mjs';
const g = await git({}, () => {});
const activity = process.env.FIXTURE_DELIVERY ? [{ hour: '2026-11-10T15', usd: 200, output: 1000000 }, { hour: '2026-11-03T15', usd: 200, output: 1000000 }] : [];
const project_activity = activity.map(a => ({ ...a, project: 'github.com/example/delivery', provider: 'codex', model: 'fixture-model' }));
const data = buildData({ activity, project_activity, this_week: {}, prices: { plan_usd_per_week: {} } }, g, { days: 21 }, { hosts: [], counts: {} });
fs.writeFileSync(process.env.FIXTURE_AUDIT, AUDIT.join('\n'));
console.log(JSON.stringify(data));
