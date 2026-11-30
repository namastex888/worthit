import assert from 'node:assert/strict';
import { CARD_TOPICS } from '../src/card.mjs';

function makeDemoData() {
  return {
    waste: [
      {
        account: 'ChatGPT Pro 200 (×2)',
        used_pct: 78,
        unused_usd: 0,
        at_risk_usd: 68,
        why: '$68 left (1 open)',
      },
    ],
    plans: [
      {
        plan: 'ChatGPT Pro 200 (×2)',
        color: '#27b888',
      },
    ],
    week: { to: '2026-11-13' },
  };
}

const D = makeDemoData();
const spec = CARD_TOPICS.waste(D);
assert.ok(Array.isArray(spec.rows), 'rows should be an array');
assert.equal(spec.rows.length, 1, 'expected one waste row');
const row = spec.rows[0];
assert.match(row.note, /\$0 unused/, 'note should contain "$0 unused"');
assert.match(row.note, /\$68 left \(1 open\)/, 'note should contain the why text for open allowance');
