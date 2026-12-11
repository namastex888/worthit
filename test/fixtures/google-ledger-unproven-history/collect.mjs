import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildData, HOME } from '../../../src/collect.mjs';
import { openStore } from '../../../src/store.mjs';

const ledger = path.join(HOME, 'weeks', 'ledger.jsonl');
const row = (date, account, usd) => ({
  key: `google|${date}|gemini-4-neon`, provider: 'google', quality: 'clean', capped: true,
  start: `${date}T08:00:00Z`, end: `${date}T10:00:00Z`, reset: `${date}T12:00:00Z`,
  meter: [0, 100], usd_measured: usd, usd_per_full_week: usd,
  ...(account === undefined ? {} : { account }),
});
const saved = [row('2026-10-30', 'unknown', 80), row('2026-11-05', 'fixture-account', 24),
  row('2026-11-04', 'unattributed', 90), row('2026-11-03', '', 92), row('2026-11-02', undefined, 94),
].map(value => JSON.stringify(value)).join('\n') + '\n';
fs.mkdirSync(path.dirname(ledger), { recursive: true });
fs.writeFileSync(ledger, saved);

const report = {
  prices: { plan_usd_per_week: { google: 10 } },
  this_week: { google: {
    usd_per_full_week: 48, meter_start_pct: 0, meter_end_pct: 100, hours: 2,
    measured: { api_usd: 48, output_tokens: 1000, cached_input_tokens: 0 },
  } },
};
const collect = () => buildData(report, null, { days: 21 }, { counts: {} }).plans.find(p => p.key === 'google');
const { history, weeks } = collect();

const db = openStore(path.join(HOME, 'worthit.db'));
try {
  db.exec(`INSERT INTO plan_value (day, provider, plan, usd_per_full_week, proof, has_unpriced)
    VALUES ('2026-11-07', 'google', 'Google AI Ultra', 20, 'measured', 0);`);
  const observe = () => {
    const prior = db.prepare("SELECT * FROM plan_value WHERE day = '2026-11-07' AND provider = 'google'");
    const savedValue = prior.get();
    const { not_compared, change_vs_last_week_pct } = collect();
    assert.deepEqual(prior.get(), savedValue, 'the saved baseline row stays intact');
    return { reasons: not_compared, change: change_vs_last_week_pct };
  };
  const missing = observe();
  // Exercise stores that carry an account tag as well as the shipped schema without one.
  db.exec('ALTER TABLE plan_value ADD COLUMN account TEXT');
  const setAccount = db.prepare("UPDATE plan_value SET account = ? WHERE day = '2026-11-07' AND provider = 'google'");
  const observeAccount = account => { setAccount.run(account); return observe(); };
  const excluded = { reasons: ['floor', 'no_baseline'], change: null };
  assert.deepEqual({ history, weeks, missing, unknown: observeAccount('unknown'),
    unattributed: observeAccount('unattributed'), empty: observeAccount(''), nullAccount: observeAccount(null),
    proven: observeAccount('fixture-account'),
  }, {
    history: [24, 48],
    weeks: [{ weeks_ago: 1, to: '2026-11-07', usd: 24 }, { weeks_ago: 0, to: '2026-11-14', usd: 48, proof: 'floor' }],
    missing: excluded, unknown: excluded, unattributed: excluded, empty: excluded, nullAccount: excluded,
    proven: { reasons: ['floor'], change: null },
  }, 'only proven Google rows feed allowance history and baseline selection');
  assert.equal(fs.readFileSync(ledger, 'utf8'), saved, 'the saved ledger stays intact');
} finally {
  db.close();
}
