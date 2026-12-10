import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const { tmp, python, env, cleanup } = isolatedEnvironment();
const weekly = fileURLToPath(new URL('../../../core/weekly.py', import.meta.url));
const run = path.join(tmp, 'run');
const day = '2026-01-05';
const reset = Date.parse('2026-01-08T00:00:00Z') / 1000;
const first = 'acct-fixture-first', second = 'acct-fixture-second';
const model = 'claude-opus-4-6';
const writeScan = scan => fs.writeFileSync(path.join(run, `${scan.host}.json`), JSON.stringify(scan));
const bucket = (session, hour, account, output) => ({
  provider: 'claude', model, session, hour: `${day}T${hour}`, account, output, requests: 1,
});

const capHost = {
  host: 'fixture-cap-host', since: `${day}T00:00:00Z`,
  accounts: { claude_current_login: [{ account: first }] },
  buckets: [bucket('cap-session', '06', first, 10000), bucket('other-session', '03', first, 20000)],
  events: [{ provider: 'claude', session: 'cap-session', ts: `${day}T06:10:00Z`,
    limit_type: 'seven_day', resets_at: reset, account: first }],
};

function stretches() {
  writeScan(capHost);
  const result = spawnSync(python, [weekly, run], {
    cwd: tmp, env: { ...env, WORTHIT_OUT: env.WORTHIT_HOME }, encoding: 'utf8', timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const weeks = path.join(env.WORTHIT_HOME, 'weeks');
  const date = fs.readdirSync(weeks).filter(name => /^\d{4}-\d{2}-\d{2}$/.test(name)).sort().at(-1);
  return JSON.parse(fs.readFileSync(path.join(weeks, date, 'report.json'), 'utf8')).claude_stints;
}

try {
  fs.mkdirSync(run);
  writeScan({
    host: 'fixture-meter-host', since: capHost.since, buckets: [],
    meter_fields: ['ts', 'session', 'label', 'model', 'week_pct', 'week_reset'],
    meter_readings: [
      ['00:00', 'meter-a', 0], ['00:01', 'meter-b', 0], ['00:02', 'meter-c', 0],
      ['03:00', 'meter-a', 50], ['06:00', 'meter-b', 100],
    ].map(([time, session, pct]) => [`${day}T${time}:00Z`, session, 'fixture-meter', model, pct, reset]),
  });

  const initial = stretches();
  assert.equal(initial.length, 1);
  assert.deepEqual(initial[0].joined_by_cap_match, [capHost.host]);
  assert.equal(initial[0].measured.output_tokens, 30000, 'host fallback includes the non-capping session');

  capHost.accounts.claude_current_login.push({ account: second });
  capHost.buckets.push(bucket('later-session', '08', second, 40000));
  assert.deepEqual(stretches(), initial, 'adding a login after the cap must preserve the historical stretches');

  capHost.accounts.claude_current_login = [];
  assert.deepEqual(stretches(), initial, 'logging out must preserve the historical stretches');

  capHost.accounts.claude_current_login = [{ account: first }];
  capHost.events.push({ ...capHost.events[0], session: 'previous-cap', ts: `${day}T02:30:00Z`,
    resets_at: reset - 3600, account: second });
  capHost.buckets.push(bucket('previous-cap', '02', second, 70000));
  const previousCapHour = stretches()[0].measured.output_tokens;
  capHost.events.pop();
  capHost.buckets.pop();

  capHost.buckets.push(bucket('next-login', '06', second, 90000));
  const currentCapHour = stretches()[0].measured.output_tokens;
  capHost.buckets.pop();

  capHost.buckets.push(bucket('unknown-session', '04', 'unattributed', 50000));
  const unattributed = stretches()[0].measured.output_tokens;
  assert.deepEqual({ previousCapHour, currentCapHour, unattributed }, {
    previousCapHour: 30000, currentCapHour: 30000, unattributed: 80000,
  });

  capHost.buckets.push(bucket('second-session-in-window', '05', second, 60000));
  assert.equal(stretches()[0].measured.output_tokens, 10000,
    'two accounts in the cap window leave only the capping session assigned after logout');
} finally { cleanup(); }
