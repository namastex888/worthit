// Gemini Helium has no "4" in its name, so Antigravity's records and settings label did not lead to its price.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { writeAgySummaries } from '../../support/antigravity.mjs';

const root = path.resolve(import.meta.dirname, '../../..'), support = path.join(root, 'test/support');
export function checkAntigravity() {
  const { tmp, home, env, cleanup } = isolatedEnvironment();
  try {
    const base = path.join(home, '.gemini/antigravity'), ts = '2026-11-13T10:30:00Z';
    writeAgySummaries(base);
    fs.writeFileSync(path.join(base, 'settings.json'), JSON.stringify({ model: 'Gemini Helium (High)' }));
    const transcript = (conversation, rows) => {
      const logs = path.join(base, 'brain', conversation, '.system_generated/logs');
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(path.join(logs, 'transcript.jsonl'), rows.map(r => JSON.stringify({ created_at: ts, ...r })).join('\n') + '\n');
    };
    // The step names no model: its generation record does, as "gemini-helium", for the step after last_step_index.
    transcript('recorded', [{ step_index: 3, input_tokens: 1e6, output_tokens: 1e5 }]);
    fs.mkdirSync(path.join(base, 'conversations'));
    const db = new DatabaseSync(path.join(base, 'conversations/recorded.db'));
    db.exec('CREATE TABLE gen_metadata (data BLOB)');
    db.prepare('INSERT INTO gen_metadata VALUES (?)').run(Buffer.from('\n\x0flast_step_index\x12\x012 MODEL_PLACEHOLDER_M99 gemini-helium '));
    db.close();
    // Neither the step nor a record names a model: the settings label decides.
    transcript('labelled', [{ step_index: 1, input_tokens: 0, output_tokens: 2e5 }]);
    transcript('named', [{ step_index: 1, model: 'gemini-helium-high', input_tokens: 0, output_tokens: 3e5 }]);
    const cli = args => {
      const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: tmp, encoding: 'utf8', timeout: 60000, maxBuffer: 16 << 20,
        env: { ...env, NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support } });
      assert.equal(r.status, 0, r.stderr || r.stdout);
      return JSON.parse(r.stdout);
    };
    const D = cli(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none']);
    assert.deepEqual(D.unpriced_models_output_tokens, {}, 'every Helium step has a price');
    const rows = cli(['sql', "SELECT model, output_tokens, api_usd FROM day_model WHERE provider='google' ORDER BY model"]);
    assert.deepEqual(rows.map(r => [r.model, r.output_tokens]), [['gemini-helium', 3e5], ['gemini-helium-high', 3e5]]);
    assert.ok(Math.abs(rows[0].api_usd - (1.5 + 0.3 * 7.5)) < 1e-6 && Math.abs(rows[1].api_usd - 0.3 * 7.5) < 1e-6, JSON.stringify(rows));
  } finally { cleanup(); }
}
