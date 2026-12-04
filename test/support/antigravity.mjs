import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Antigravity keeps conversation_summaries.db next to brain/. A root with recent transcripts and no
// summaries file adds a project-attribution warning, so fixtures that write transcripts also write this file.
// rows: [[conversation_id, workspace_uris text]]; titles and previews are synthetic placeholders.
export function writeAgySummaries(base, rows = []) {
  fs.mkdirSync(base, { recursive: true });
  const db = new DatabaseSync(path.join(base, 'conversation_summaries.db'));
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT '',
    preview text NOT NULL DEFAULT '', workspace_uris text NOT NULL)`);
  const add = db.prepare('INSERT OR REPLACE INTO conversation_summaries (conversation_id, title, preview, workspace_uris) VALUES (?, ?, ?, ?)');
  for (const [id, uris] of rows) add.run(id, 'fixture-secret-title', 'fixture-secret-preview', uris);
  db.close();
}
