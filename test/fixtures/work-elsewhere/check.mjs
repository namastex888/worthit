// #225: usage is filed under the folder a session started in. A project whose Claude Code sessions worked in other
// projects says so, with the share, and no usage moves. Synthetic repositories and logs, real CLI runs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { projectsText, workElsewhere } from '../../../src/projects.mjs';

const root = path.resolve(import.meta.dirname, '../../..'), support = path.join(root, 'test/support');
const iso = isolatedEnvironment(), { tmp, env } = iso;
Object.assign(env, { WORTHIT_HOME: path.join(tmp, 'store'), NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`, PYTHONPATH: support }); delete env.WORTHIT_NO_CACHE;      // the scan cache keeps the folders of a request, and the project of a folder that is gone later
const cli = args => { const r = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), ...args], { cwd: tmp, env, encoding: 'utf8', timeout: 60000, maxBuffer: 16 << 20 }); assert.equal(r.status, 0, r.stderr || r.stdout); return JSON.parse(r.stdout); };
const scan = () => cli(['--json', '--no-files', '--git', 'no', '--ai', 'no', '--hosts', 'none']);
const repo = name => { const dir = path.join(tmp, 'code', name); fs.mkdirSync(path.join(dir, '.git'), { recursive: true }); fs.mkdirSync(path.join(dir, 'src/deep'), { recursive: true }); fs.writeFileSync(path.join(dir, '.git/config'), `[remote "origin"]\n\turl = https://github.com/acme/${name}.git\n`); return dir; };
try {
  const api = repo('app-api'), web = repo('web-client'), docs = repo('docs-site'), notes = path.join(tmp, 'notes'), copy = path.join(tmp, 'api-worktree');
  fs.mkdirSync(notes); fs.mkdirSync(path.join(copy, 'src'), { recursive: true });
  fs.mkdirSync(path.join(api, '.git/worktrees/copy'), { recursive: true }); fs.writeFileSync(path.join(api, '.git/worktrees/copy/commondir'), '../..\n'); fs.writeFileSync(path.join(copy, '.git'), `gitdir: ${path.join(api, '.git/worktrees/copy')}\n`);
  const use = (name, input) => ({ type: 'tool_use', name, input }), edit = file => use('Edit', { file_path: file, old_string: 'SECRET-CONTENT', new_string: 'x' });
  const session = (id, cwd, requests) => { const file = path.join(env.CLAUDE_CONFIG_DIR, `projects/p/${id}.jsonl`); fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, requests.flatMap((lines, i) => lines.map(({ model = 'claude-sonnet-5-5', tools = [] }) => ({ type: 'assistant', timestamp: '2026-11-13T12:00:00Z', sessionId: id, cwd, requestId: `${id}-${i}`,
      message: { id: `${id}-${i}`, role: 'assistant', ...(model ? { model } : {}), usage: { input_tokens: 0, output_tokens: 1000 }, content: [{ type: 'text', text: 'ok' }, ...tools] } }))).map(x => JSON.stringify(x)).join('\n') + '\n'); };
  const one = (...tools) => [{ tools }], times = (n, f) => Array.from({ length: n }, f);
  session('mixed', api, [
    ...times(6, () => one(edit(path.join(api, 'src/deep/a.js')))),
    ...times(2, () => one(edit(path.join(copy, 'src/a.js')))),                                                        // a worktree of the same project is not elsewhere
    [{ tools: [use('Read', { file_path: path.join(api, 'src/a.js') })] }, { tools: [edit(path.join(web, 'src/deep/b.js'))] }, { tools: [edit(path.join(web, 'src/c.js'))] }],   // one request in three lines counts once
    one(use('Write', { file_path: path.join(web, 'new.js'), content: 'x' })), one(use('NotebookEdit', { notebook_path: path.join(web, 'n.ipynb') })),
    [{ model: null, tools: [edit(path.join(web, 'src/d.js'))] }, { tools: [] }],                                       // the copy with a model takes the request over, with its files
    one(edit(path.join(notes, 'todo.md'))), one(use('Read', { file_path: 'src/relative.js' })), one(edit(path.join(tmp, 'gone/x.js'))), one(),
  ]);
  const run = command => one(use('Bash', { command, description: `cd ${web}` }));
  session('commands', api, [run(`cd ${web} && npm test`), run(`x=1; git -C "${web}/src" status`), run(`cd ${api}/src`),
    // none of these names a place it works in
    run(`cat ${web}/src/b.js`), run('cd "$OTHER"'), run('cd src'), run(`echo "please cd ${web}"`), run(`cat > notes.md <<'X'\ncd ${web}\nX`)]);
  session('inside', web, times(12, () => one(edit(path.join(web, 'src/b.js')))));
  session('few', docs, times(3, () => one(edit(path.join(web, 'src/b.js')))));
  session('talk', api, [one()]);
  // Shell text: a real command counts, the same words inside quotes, a comment or a here-document do not.
  const tools = repo('dev-tools'), hidden = repo('secret-place'), spaced = repo('two words');
  const works = [`(cd ${hidden} && make)`, `cd "${spaced}" && ls`, `git -C '${spaced}' status`, `cat > a <<'X'\ntext\nX\ncd ${hidden}`, `grep x <<< "hi" && cd ${hidden}`, `if true; then cd ${hidden}; fi`, `cd -- ${hidden}`, `cd ${hidden}>/dev/null`, `A=1 git -c x=y -C ${hidden} status`, `echo "a" # note\ncd ${hidden}`],
    names = [`cd\n${hidden}/run`, `git commit -m "fix:\ncd ${hidden}\n"`, `echo "run (cd ${hidden} && test)"`, `# note; cd ${hidden}`, `echo 'a; cd ${hidden} && b'`, `cd "${hidden}/$X"`, `cat <<X\ncd ${hidden}`, '\n'.repeat(200000) + 'cd', '; '.repeat(100000) + '"'.repeat(9999)];
  session('shell', tools, [...works, ...names].map(run));
  // A session whose own folder is gone still knows its own files, so its share is not too high.
  const gone = path.join(tmp, 'gone-worktree'), left = repo('left-over'); fs.mkdirSync(path.join(left, '.git/worktrees/gone'), { recursive: true });
  fs.writeFileSync(path.join(left, '.git/worktrees/gone/commondir'), '../..\n'); fs.mkdirSync(path.join(gone, 'src'), { recursive: true }); fs.writeFileSync(path.join(gone, '.git'), `gitdir: ${path.join(left, '.git/worktrees/gone')}\n`);
  session('gone', gone, [...times(9, () => one(edit(path.join(gone, 'src/a.js')))), one(edit(path.join(web, 'src/b.js')))]);

  scan(); fs.rmSync(gone, { recursive: true });
  const D = scan(), row = name => D.projects.rows.find(r => r.name === name);
  assert.deepEqual([row('app-api').requests, row('web-client').requests, row('docs-site').requests], [25, 12, 3], 'no usage moves');
  const warning = "In Claude Code sessions started here, 40% of the steps that name a file or folder in a project were in other projects. All of it is counted here, so this project's cost can be too high and theirs too low.";
  assert.deepEqual(row('app-api').work_elsewhere, { located_requests: 15, elsewhere_requests: 6, share_pct: 40, source: 'claude', warning });
  assert.deepEqual(row('web-client').work_elsewhere, { located_requests: 12, elsewhere_requests: 0, share_pct: 0, source: 'claude', warning: null });
  assert.deepEqual(row('docs-site').work_elsewhere, { located_requests: 3, elsewhere_requests: 3, share_pct: 100, source: 'claude', warning: null }, 'three requests are too few to warn');
  assert.deepEqual([row('dev-tools').work_elsewhere.located_requests, row('dev-tools').work_elsewhere.elsewhere_requests], [works.length, works.length], 'commands, not text');
  assert.deepEqual([row('left-over').work_elsewhere.located_requests, row('left-over').work_elsewhere.elsewhere_requests], [10, 1], 'a removed worktree');
  const { audit_log } = cli(['--json', '--fresh', '--git', 'no', '--ai', 'no', '--hosts', 'none']), audit = fs.readFileSync(audit_log, 'utf8');
  assert.ok(audit.includes('claude tool folder (config)')); assert.ok(!audit.includes('secret-place'), 'a folder that only a tool call names stays out of the audit log');
  assert.deepEqual([workElsewhere(53, 13).share_pct, !!workElsewhere(53, 13).warning], [25, true], 'the share shown and the warning agree');
  assert.deepEqual([workElsewhere(0, 0), workElsewhere(10, 2).warning, !!workElsewhere(10, 3).warning, workElsewhere(9, 9).warning], [null, null, true, null]);

  assert.deepEqual(scan().projects.rows, D.projects.rows, 'the same from the scan cache');
  assert.deepEqual(cli(['projects']).rows, D.projects.rows);
  assert.equal(projectsText(D).split('\n').filter(l => l === `  ! ${warning}`).length, 1);
  const saved = fs.readFileSync(path.join(env.WORTHIT_HOME, 'run-keep/local.json'), 'utf8');
  assert.ok(!saved.includes('SECRET-CONTENT') && !saved.includes('/src/deep'), 'no file name, folder or content in the saved scan');
  const demo = cli(['projects', '--demo']); assert.ok(demo.rows.some(r => r.work_elsewhere?.warning) && demo.rows.some(r => r.work_elsewhere && !r.work_elsewhere.warning));
  console.log('work-elsewhere: PASS');
} finally { iso.cleanup(); }
