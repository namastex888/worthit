// M5.1 follow-ups: weekly.mjs floor baseline handling & direct scan_errors support, draw.mjs scan_errors note, SCHEMA & SKILL.md docs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareWeekly } from '../../../src/weekly.mjs';
import { machineNotes } from '../../../src/draw.mjs';
import { SCHEMA } from '../../../src/query.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// 1. prepareWeekly suppresses comparison and adds 'floor' when previous proof is 'floor' (or any non-'measured').
const baseData = {
  generated_at: '2026-11-14T12:00:00.000Z',
  week: { from: '2026-11-07', to: '2026-11-14' },
  machines: 1,
  machines_missing: [],
  machines_left_out: [],
  machines_retained: [],
  machines_retired: [],
  plans: [{ plan: 'Claude Ultra', usd_per_full_week: 600, times_plan_price: 13, proof: 'measured' }],
};
const baselineFloor = {
  generated_at: '2026-11-07T12:00:00.000Z',
  week_to: '2026-11-07',
  source_roots: [],
  plans: [{ plan: 'Claude Ultra', usd_per_full_week: 500, has_unpriced: true, proof: 'floor' }],
};
const weeklyFloor = prepareWeekly(structuredClone(baseData), baselineFloor);
assert.equal(weeklyFloor.plans[0].change_vs_last_week_pct, null);
assert.ok(weeklyFloor.plans[0].not_compared.includes('floor'), 'previous floor proof must include floor in not_compared');

// 2. prepareWeekly and machineNotes handle direct scan_errors even if machines_missing was not mirrored.
const errData = {
  ...structuredClone(baseData),
  scan_errors: [{ machine: 'this machine', errors: ['permission denied'], error_count: 1 }],
};
const wErr = prepareWeekly(errData, null);
assert.equal(wErr.safe_to_post, false, 'direct scan_errors must make weekly unsafe');
assert.ok(wErr.reasons.some(r => /scan error/i.test(r)));

const notes = machineNotes(errData);
assert.ok(notes.some(n => /scan error/i.test(n)), 'machineNotes surfaces direct scan_errors');

// 3. SCHEMA & SKILL.md document M5.1/M5.2 fields.
assert.match(SCHEMA['plans.not_compared'].about, /unpriced_model/);
assert.ok(SCHEMA['scan.result'].fields.scan_errors);
assert.ok(SCHEMA['scan.result'].fields.unpriced_models_output_tokens);
assert.ok(SCHEMA['scan.result'].fields.warnings);
assert.match(SCHEMA.day_model.columns.provider, /google.*Antigravity/i);

const skill = fs.readFileSync(path.join(root, 'skills/worthit/SKILL.md'), 'utf8');
const modelMixFloor = 'When `usd_per_m_output` is null and `output_tokens` is positive, `api_usd` covers priced usage only: say at least.';
assert.ok(SCHEMA['pricing.coverage'].fields['model_mix.series[], model_mix.open, model_mix.closed'].includes(modelMixFloor));
assert.ok(skill.split('\n').find(line => line.startsWith('| `model_mix` |')).includes(modelMixFloor));
const toolsFloor = 'Say at least for `tools[].usd` when `unpriced_output_tokens` is positive or the matching plan has `has_unpriced: true` (match by key, using `google` for `antigravity`). The plan flag covers its allowance observation. If the run lists unpriced models and input-only usage cannot be ruled out for this tool, also say at least.';
assert.ok(SCHEMA['pricing.coverage'].fields['tools[].unpriced_output_tokens'].includes(toolsFloor));
assert.ok(skill.split('\n').find(line => line.startsWith('| `tools[].unpriced_output_tokens` |')).includes(toolsFloor));
assert.match(skill, /months\[\]\.has_unpriced/);
assert.match(skill, /unpriced_model/);
assert.match(skill, /unpriced_output_tokens/);
assert.match(skill, /scan_errors/);
assert.match(skill, /unpriced_models_output_tokens/);
assert.match(skill, /weekly_limit_usd.*measured/i);

for (const text of [SCHEMA['days.result'].about, skill]) {
  assert.match(text, /has_unpriced/);
  assert.match(text, /day_basis.*local.*utc/);
  assert.match(text, /worthit days: totals flagged 1 are at least the priced dollars shown/);
}
assert.match(SCHEMA.totals.fields.output_tokens_change_pct, /any scan error/);
assert.match(SCHEMA.totals.fields.api_value_change_pct, /either usage week.*unpriced usage/);
console.log('m5-schema-and-weekly-followup: PASS');
