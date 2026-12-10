import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';

const extractor = fileURLToPath(new URL('../../../core/extract_usage.py', import.meta.url));
const support = fileURLToPath(new URL('../../support/', import.meta.url));
const { home, python, env, cleanup } = isolatedEnvironment();
delete env.METER_STATE_DIR;
const amHome = path.join(home, 'custom-am');
const amMeter = path.join(amHome, 'meter');
const defaultMeter = path.join(home, '.automagik', 'meter');
const now = '2026-11-20T12:00:00Z';

function writeMeter(dir, label) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'meter.db'));
  try {
    db.exec(`CREATE TABLE usage (
      id TEXT PRIMARY KEY, hour_ms INTEGER, harness TEXT, model TEXT,
      input_uncached INTEGER, cache_read INTEGER, cache_write_5m INTEGER,
      cache_write_1h INTEGER, output INTEGER, reasoning INTEGER, events INTEGER,
      reported_usd REAL
    )`);
    const insert = db.prepare('INSERT INTO usage VALUES (?, ?, ?, ?, 1, 0, 0, 0, ?, 0, 1, 0.01)');
    insert.run(`${label}-omp`, Date.parse(now), 'omp', 'fixture-model', 10);
    insert.run(`${label}-dsh`, Date.parse(now), 'dsh-tui', 'fixture-model', 20);
  } finally {
    db.close();
  }
  fs.writeFileSync(path.join(dir, 'claude-limits.jsonl'), JSON.stringify({ ts: now, session: label }) + '\n');
}

function check(label, overrides, stores) {
  const scan = spawnSync(python, [extractor, '1'], {
    cwd: home, encoding: 'utf8', timeout: 10000,
    env: { ...env, PYTHONPATH: support, FIXTURE_NOW: now, ...overrides },
  });
  assert.ifError(scan.error);
  assert.equal(scan.status, 0, scan.stderr);
  const { meter_usage, meter_readings } = JSON.parse(scan.stdout);
  assert.deepEqual(meter_usage.map(([id, , harness, , , , , output]) => [id, harness, output]),
    stores.flatMap(store => [[`${store}-omp`, 'omp', 10], [`${store}-dsh`, 'dsh-tui', 20]]), label);
  assert.deepEqual(meter_readings.map(([, session]) => session), stores, `${label} Claude limits`);
}

try {
  writeMeter(amMeter, 'custom');
  assert.equal(fs.existsSync(defaultMeter), false);
  check('absolute AM_HOME alone', { AM_HOME: amHome }, ['custom']);

  writeMeter(defaultMeter, 'default');
  check('relative AM_HOME is ignored', { AM_HOME: 'custom-am' }, ['default']);

  const alias = path.join(home, 'meter-alias');
  fs.symlinkSync(amMeter, alias, 'dir');
  check('METER_STATE_DIR alias sees the same store once', { METER_STATE_DIR: alias, AM_HOME: amHome }, ['custom', 'default']);

  const override = path.join(home, 'override');
  writeMeter(override, 'override');
  check('METER_STATE_DIR comes first', { METER_STATE_DIR: override, AM_HOME: amHome }, ['override', 'custom', 'default']);
  console.log('meter-store-am-home: PASS');
} finally {
  cleanup();
}
