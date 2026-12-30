// worthit collectors: scan local logs (bundled Python core), price and read the weekly meters, git activity
// (GitHub search + the usagemeter store), then shape everything into the one DATA object the dashboard draws.
// AUDIT records collector activity; exclusions are named in the README and audit header.
import { comparisonReasons, diagnostics, errorDetail } from './evidence.mjs';
import { openStore, storeSchemaVersion } from './store.mjs';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process'; import { createRequire } from 'node:module';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');   // loaded here, after quiet.mjs, so its 'experimental' warning stays silent
import { C } from './draw.mjs';
import { settings } from './settings.mjs';
import { buildProjects, projectFromKey } from './projects.mjs';
import { PR_HISTORY_MS } from './pr-evidence.mjs';
import { collectDeliveryEvidence } from './delivery-forges.mjs';
import { roundPercent } from './percent.mjs';
import { readHosts, writeHosts, activeHosts, retirementBlocks, retirementStatement } from './hosts.mjs';
import { copyFileAtomic, writeFileAtomic, cleanSavedTemps } from './atomic.mjs';
import { RULES_VERSION, readSavedDays, planRecount, planPrRecount, olderDays, copySavedDays, recordRecount, savedDaysReport, savedDayNotes, ensureRulesColumn, applyRecount, historyFollowed } from './saved-days.mjs';
import { unreadCoverage, saveRootCoverage, sourceRootPolicy, rootHash } from './source-roots.mjs';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const HOME = process.env.WORTHIT_HOME || path.join(os.homedir(), '.worthit');
const historyFile = path.join(HOME, 'history.json');
export function readHistory() {
  try { return JSON.parse(fs.readFileSync(historyFile, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return { days: {} };
    if (error instanceof SyntaxError) throw new Error('history.json contains invalid JSON. Repair it or restore it from a backup.');
    throw new Error('cannot read history.json. Check file access and retry.');
  }
}
export const tilde = p => String(p).startsWith(os.homedir()) ? '~' + String(p).slice(os.homedir().length) : String(p);
export const AUDIT = [];
export const audit = (kind, text) => { AUDIT.push(new Date().toISOString() + '  ' + kind.padEnd(5) + ' ' + text); };
export function writeAudit(file, version) {
  audit('write', tilde(file));
  fs.writeFileSync(file, [`worthit ${version} audit log · ${new Date().toISOString()}`, "Recorded session-log and repository metadata (.git, commondir, config) reads and cache hits, collector commands, network activity, agent calls, sent data and output writes. It does not list executable lookup (which), hardware probes, the zstd decompressor used for .zst logs, the account ids read from Claude and Codex login files (.claude.json, auth.json; hashed), the model names read from Gemini/Antigravity settings (.gemini/antigravity-cli/settings.json, .gemini/antigravity/settings.json, .gemini/settings.json), claude-limits.jsonl in the meter state directories, ~/.ssh/config, all reads and writes inside worthit's own store folder (WORTHIT_HOME, default ~/.worthit: its database and its sidecar files, caches, saved scans, settings and temporary files), or temporary files and working directories worthit creates under the system temporary folder, including rendering scratch and AI-agent working directories. Some store writes are listed, not all. Kinds: read, cache, run, net, agent, sent, write, note.", '', ...AUDIT, ''].join('\n'));
}
export const has = c => spawnSync('which', [c], { stdio: 'ignore' }).status === 0;
const H = 3600e3, DAY = 24 * H;
const LANE = 'https://github.com/automagik-dev/automagik/releases/download/meter-lane/meter.json';

// ---------------------------------------------------------------- other machines: the ssh hosts already saved on this computer
export function sshHosts() {             // aliases from ~/.ssh/config and its Include files; nothing is contacted here
  const dir = path.join(os.homedir(), '.ssh'), seen = new Set(), out = [];
  const read = (file, depth) => {
    if (depth > 4 || seen.has(file)) return; seen.add(file);
    let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
    let cur = null; const flush = () => { if (cur) out.push(cur); cur = null; };
    for (const raw of text.split('\n')) {
      const l = raw.trim(); if (!l || l.startsWith('#')) continue;
      const sp = l.search(/[\s=]/), k = (sp < 0 ? l : l.slice(0, sp)).toLowerCase(), v = sp < 0 ? '' : l.slice(sp + 1).replace(/^[\s=]+/, '').trim();
      if (k === 'include') { for (const pat of v.split(/\s+/)) { const p = pat.replace(/^~/, os.homedir()), abs = path.isAbsolute(p) ? p : path.join(dir, p);
        if (!abs.includes('*')) { read(abs, depth + 1); continue; }
        const d = path.dirname(abs), re = new RegExp('^' + path.basename(abs).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
        let names = []; try { names = fs.readdirSync(d); } catch {} names.filter(n => re.test(n)).sort().forEach(n => read(path.join(d, n), depth + 1)); } }
      else if (k === 'host') { flush(); cur = { names: v.split(/\s+/).filter(Boolean), hostname: '', user: '' }; }
      else if (k === 'match') flush();
      else if (cur && k === 'hostname') cur.hostname = v; else if (cur && k === 'user') cur.user = v;
    }
    flush();
  };
  read(path.join(dir, 'config'), 0);
  const forge = /(github|gitlab|bitbucket|gitea|codeberg|sourcehut|dev\.azure)/i, res = [];
  for (const b of out) { if (b.user === 'git' || forge.test(b.hostname)) continue;
    for (const n of b.names) if (!/[*?!]/.test(n) && !forge.test(n) && !res.some(x => x.alias === n)) res.push({ alias: n, hostname: b.hostname || n }); }
  return res;
}
const HOSTS_FILE = path.join(HOME, 'hosts.json');
export const savedHosts = () => { if (!fs.existsSync(HOSTS_FILE)) return null; const known = new Set(sshHosts().map(x => x.alias)); return activeHosts(HOME, readHosts(HOME).selected).filter(a => known.has(a)); };
export const saveHosts = sel => { writeHosts(HOME, { ...readHosts(HOME), selected: activeHosts(HOME, sel) }); audit('write', tilde(HOSTS_FILE) + `  (${sel.length} machines remembered)`); };

// ---------------------------------------------------------------- step 1: scan
const SPAN = { claude: [0, .68], codex: [.68, .97], antigravity: [.97, .99], alex: [.99, 1] }, TOOL = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', alex: 'alex', omp: 'omp', dsh: 'dsh', meter: 'usagemeter store' };
const readScan = file => { try { const value = JSON.parse(fs.readFileSync(file, 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : null; } catch { return null; } };
const validScan = v => !!v && typeof v === 'object' && !Array.isArray(v) && typeof v.host === 'string' && v.host.length > 0 && typeof v.since === 'string' && v.since.length > 0 && Array.isArray(v.buckets);
function savedLeftOut(keepDir, selected, retired, freshHosts) {
  // Saved aliases remain known after SSH config changes, until explicitly retired.
  const aliases = new Set(sshHosts().map(h => h.alias));
  if (fs.existsSync(keepDir)) for (const entry of fs.readdirSync(keepDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== 'local.json') aliases.add(entry.name.slice(0, -5));
  }
  const leftOut = [];
  for (const alias of aliases) {
    const file = path.join(keepDir, alias + '.json');
    if (alias === 'local' || retired.some(r => r.machine === alias) || selected.includes(alias) || !fs.existsSync(file)) continue;
    const saved = readScan(file);
    // Only a fresh equivalent machine answers for an omitted alias; a fallback cannot.
    if (saved?.host && freshHosts.has(saved.host)) continue;
    const unknown = !saved || !Array.isArray(saved.buckets) || !Array.isArray(saved.meter_usage);
    if (unknown || saved.buckets.length || saved.meter_usage.length) leftOut.push(alias);
  }
  return leftOut;
}
export async function scan(cfg, on) {
  // Validate before creating run results. B never sends a spec or HMAC key to a reader.
  const rootPolicy = cfg.rootPolicy || sourceRootPolicy(HOME, cfg.hosts || []);
  for (const probe of rootPolicy.probes) audit('run', `source-root identity preflight: ${probe.machine === 'local' ? 'local python3 -' : `ssh ${probe.machine} "python3 -"`} (hostname, platform, euid/egid; no path, spec or key; ${probe.ok ? 'answered' : 'failed'})`);
  const rootsStore = rootPolicy.store;
  cleanSavedTemps(HOME);
  const startedAt = Date.now(), retirement = readHosts(HOME).retired;
  cfg = { ...cfg, hosts: activeHosts(HOME, cfg.hosts || []) };
  for (const r of retirement) {
    const snapshot = path.join(HOME, 'run-keep', 'retired', r.machine + '.json');
    if (!fs.existsSync(snapshot)) throw new Error(`${r.machine}: frozen snapshot missing at ${snapshot}. Restore it, or run worthit hosts unretire ${r.machine} to remove retirement and ask the machine again.`);
  }
  const py = ['python3', 'python'].find(has);
  if (!py) throw new Error('Python 3 is needed for the log scanner. macOS: xcode-select --install · Linux: install python3 with your package manager.');
  const { declared, identity, withheld, unknown, established, declaredIds } = rootPolicy;
  const runs = path.join(HOME, 'run'), runDir = path.join(runs, String(process.pid)); fs.mkdirSync(runs, { recursive: true });
  for (const x of fs.readdirSync(runs)) { let alive = false; try { process.kill(+x, 0); alive = /^\d+$/.test(x); } catch { /* gone */ } if (!alive || +x === process.pid) fs.rmSync(path.join(runs, x), { recursive: true, force: true }); }
  fs.mkdirSync(runDir, { recursive: true });
  const script = path.join(ROOT, 'core', 'extract_usage.py'), counts = { claude: 0, codex: 0, antigravity: 0, alex: 0 };
  const cache = path.join(HOME, 'run-counts.json'), keepDir = path.join(HOME, 'run-keep');
  if (!declared.size && !cfg.fresh && !retirement.length && process.env.WORTHIT_REUSE && fs.existsSync(path.join(keepDir, 'local.json'))) {
    const keepFiles = fs.readdirSync(keepDir, { withFileTypes: true }).filter(f => f.isFile() && f.name.endsWith('.json'));
    if (keepFiles.length && validScan(readScan(path.join(keepDir, 'local.json'))) && keepFiles.every(f => validScan(readScan(path.join(keepDir, f.name))))) {
      for (const f of keepFiles) fs.copyFileSync(path.join(keepDir, f.name), path.join(runDir, f.name));
      audit('note', 'WORTHIT_REUSE: using the previous scan'); return { runDir, counts: JSON.parse(fs.readFileSync(cache, 'utf8')), hosts: [], left_out: savedLeftOut(keepDir, cfg.hosts, retirement, new Set()), started_at: 0 };
    }
    audit('note', 'WORTHIT_REUSE ignored: saved scan failed validation');
  }
  let cached = 0; const names = cfg.hosts || [], pcts = { local: 0 }; names.forEach(a => { pcts[a] = 0; });
  const coverageByMachine = new Map();
  const privatePaths = Object.values(rootsStore.state.machines).flatMap(entry => entry.roots.flatMap(root => [root, ...root.revisions].map(r => r.spec.path))).sort((a, b) => b.length - a.length);
  const sanitizeSaved = value => {
    if (typeof value === 'string') { for (const privatePath of privatePaths) value = privatePath === '/' ? value.replace(/(^|[\s"'=])\/[^\s"']+/g, '$1<private-root>') : value.replaceAll(privatePath, '<private-root>'); return value; }
    if (Array.isArray(value)) return value.map(sanitizeSaved);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [sanitizeSaved(key), sanitizeSaved(item)]));
    return value;
  };
  const emit = detail => { const v = Object.values(pcts); on({ pct: v.reduce((a, b) => a + b, 0) / v.length, detail, counts }); };
  if (!withheld.has('local')) audit('run', `${py} core/extract_usage.py ${cfg.days}   (reads local session logs and repository .git, commondir and config metadata, read-only)`);
  const savedOnly = machine => {
    const rawPrevious = readScan(path.join(keepDir, machine + '.json'));
    const previous = validScan(rawPrevious) ? rawPrevious : null;
    // An empty transport envelope is absence of evidence, never an empty answer.
    const data = previous ? sanitizeSaved(previous) : { host: identity.get(machine)?.host || null, generated_at: null, since: null, days: 0, stats: {}, accounts: {}, errors: [],
      buckets: [], meters: [], events: [], meter_usage: [], meter_readings: [], meter_fields: [], sessions: [] };
    const roots = unreadCoverage(HOME, rootsStore, machine, identity.get(machine), new Date(startedAt).toISOString(), !identity.has(machine), true);
    coverageByMachine.set(machine, roots);
    if (unknown.has(machine)) for (const root of roots) root.reasons = [...new Set([...root.reasons, 'identity_unknown'])].sort();
    data.source_roots = roots;
    writeFileAtomic(path.join(runDir, machine + '.json'), JSON.stringify(data));
    saveRootCoverage(HOME, machine, roots);
    return { alias: machine, ok: !!previous, files: 0, ...(previous ? { saved_at: previous.generated_at || null } : {}) };
  };
  let localState = withheld.has('local') ? savedOnly('local') : null;
  const local = localState ? Promise.resolve() : (async () => {
    await cfg.waitForMeter;
    return new Promise((res, rej) => {
      const p = spawn(py, [script, String(cfg.days)], { env: { ...process.env, WORTHIT_HOME: HOME, WORTHIT_PROGRESS: '1', PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
      const out = fs.createWriteStream(path.join(runDir, 'local.json')), written = new Promise(r => { out.on('finish', r); out.on('error', r); }); p.stdout.pipe(out);
      let buf = '', errs = '';
      p.stderr.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!l.startsWith('@f\t') && !l.startsWith('@c\t')) { errs += l + '\n'; continue; }
        const [mark, tool, a, b, file] = l.split('\t'), hit = mark === '@c'; if (tool === 'repository') { audit('read', tilde(file) + '  (repository metadata)'); continue; } counts[tool] = (counts[tool] || 0) + 1; if (hit) cached++; audit(hit ? 'cache' : 'read', tilde(file) + (hit ? '  (unchanged since the last run: not read again)' : ''));
        const [lo, hi] = SPAN[tool] || [0, 1]; pcts.local = +b > 0 ? lo + (hi - lo) * (+a / +b) : lo; emit(`${names.length ? 'this machine · ' : ''}${TOOL[tool] || tool} · ${hit ? 'unchanged, from cache · ' : ''}${tilde(file)}`); } });
      p.on('error', rej); p.on('close', async code => { await written; pcts.local = 1;
        if (code) return rej(new Error('scanner failed: ' + (errs.trim().split('\n').pop() || 'exit ' + code)));
        const localFile = path.join(runDir, 'local.json');
        if (!validScan(readScan(localFile))) { fs.rmSync(localFile, { force: true }); return rej(new Error('scanner returned invalid scan JSON')); }
        res(); });
    });
  })();
  const remote = (cfg.hosts || []).map(alias => withheld.has(alias) ? Promise.resolve(savedOnly(alias)) : new Promise(res => {      // other machines over ssh: the same script, piped in, nothing installed there
    audit('run', `ssh ${alias} "nice python3 - ${cfg.days}" < core/extract_usage.py   (same read-only scanner, piped in; repository ids returned with usage; nothing is installed there)`);
    const p = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', alias, `env WORTHIT_PROGRESS=1 PYTHONDONTWRITEBYTECODE=1 nice python3 - ${cfg.days}`], { stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '', files = 0, hcached = 0;
    p.stderr.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.startsWith('@f\t') && !l.startsWith('@c\t')) continue;
      const [mark, tool, a, b, file] = l.split('\t'), hit = mark === '@c'; if (tool === 'repository') { audit('read', alias + ':' + file + '  (repository metadata)'); continue; } files++; if (hit) hcached++; audit(hit ? 'cache' : 'read', alias + ':' + file + (hit ? '  (unchanged since the last run: not read again)' : ''));
      const [lo, hi] = SPAN[tool] || [0, 1]; pcts[alias] = +b > 0 ? lo + (hi - lo) * (+a / +b) : lo; emit(`${alias} · ${TOOL[tool] || tool} · ${hit ? 'unchanged, from cache · ' : ''}${file}`); } });
    const f = path.join(runDir, alias + '.json'), out = fs.createWriteStream(f), written = new Promise(r => { out.on('finish', r); out.on('error', r); }); p.stdout.pipe(out); fs.createReadStream(script).pipe(p.stdin);
    p.stdin.on('error', () => {}); p.on('error', () => { pcts[alias] = 1; res({ alias, ok: false, files: 0 }); });
    p.on('close', async code => { await written; const ok = !code && fs.existsSync(f) && validScan(readScan(f)); if (!ok) fs.rmSync(f, { force: true }); pcts[alias] = 1; audit('run', `ssh ${alias} finished: ${ok ? files + ' files read' : 'no data (' + (code ? 'exit ' + code : 'invalid scan JSON') + ')'}`); emit(`${alias} · ${ok ? 'done' : 'no answer'}`); res({ alias, ok, files, cached: hcached }); });
  }));
  await local; const hosts = await Promise.all(remote);
  // a machine that gave no answer keeps its last saved scan, and the run says so: a week never shrinks because one machine was asleep
  for (const x of hosts) { const k = path.join(keepDir, x.alias + '.json'); if (withheld.has(x.alias) || x.ok || !fs.existsSync(k)) continue;
    const saved = readScan(k); if (!validScan(saved)) { audit('note', `${x.alias} gave no answer and saved scan is invalid`); continue; }
    fs.copyFileSync(k, path.join(runDir, x.alias + '.json')); x.ok = true; x.saved_at = saved.generated_at || fs.statSync(k).mtime.toISOString(); audit('note', `${x.alias} gave no answer: its last saved scan (${x.saved_at}) is used`); }
  // A failed preflight may be followed by an answering legacy alias. Classify
  // its actual host before deduplication can let fresh usage replace a root floor.
  for (const machine of ['local', ...hosts.filter(x => x.ok && !x.saved_at).map(x => x.alias)]) {
    if (withheld.has(machine)) continue;
    const file = path.join(runDir, machine + '.json'), data = readScan(file);
    if (!data?.host) continue;
    const machineId = rootHash(rootsStore.key, 'machine-v1', [data.host]);
    if (declaredIds.has(machineId)) {
      withheld.add(machine); unknown.add(machine);
      const state = { ...savedOnly(machine), identity_unknown: true };
      if (machine === 'local') localState = state;
      else Object.assign(hosts.find(x => x.alias === machine), state);
      for (const owner of declared.keys()) if (established.get(owner) === machineId) {
        unknown.add(owner);
        if (coverageByMachine.has(owner)) savedOnly(owner);
      }
      audit('note', `${machine}: fresh answer discarded (identity_unknown); declared physical machine uses saved data only`);
    } else {
      if (data.errors?.length || data.stats?.cache_error) {
        const detail = diagnostics({ ...data, cache_error: data.stats?.cache_error });
        data.errors = detail.errors;
        data.error_count = detail.error_count;
        if (detail.cache_error) (data.stats ||= {}).cache_error = detail.cache_error;
      }
      data.machine_id = machineId; data.source_roots = [];
      writeFileAtomic(file, JSON.stringify(data));
    }
  }
  // two ssh aliases can point at one machine: keep the first answer, drop the repeat so nothing is counted twice
  const hostOf = f => readScan(f)?.host || null;
  const seenHost = new Map([[hostOf(path.join(runDir, 'local.json')), 'this machine']]);
  for (const x of [...hosts].sort((a, b) => !!a.saved_at - !!b.saved_at)) { if (!x.ok) continue; const f = path.join(runDir, x.alias + '.json'), hn = hostOf(f);   // fresh answers first: a saved copy never wins over one
    if (hn && seenHost.has(hn)) { x.same_as = seenHost.get(hn); x.ok = false; delete x.saved_at; fs.rmSync(f, { force: true }); audit('note', `${x.alias} is the same machine as ${x.same_as} (${hn}): its copy is dropped`); } else if (hn) seenHost.set(hn, x.alias); }
  const freshHosts = new Set([...(localState ? [] : ['local']), ...hosts.filter(x => x.ok && !x.saved_at && !x.identity_unknown).map(x => x.alias)]
    .map(alias => readScan(path.join(runDir, alias + '.json'))?.host).filter(h => typeof h === 'string' && h));
  // Merge only the deduplicated machines (including local), before pricing and persisting run-keep.
  const mergeArgs = [path.join(ROOT, 'core', 'merge_scans.py'), runDir, keepDir, HOSTS_FILE, String(startedAt), String(cfg.days), JSON.stringify([...(localState ? [] : ['local.json']), ...hosts.filter(x => x.ok && !x.saved_at && !x.identity_unknown).map(x => x.alias + '.json')])];
  audit('run', `${py} core/merge_scans.py ${mergeArgs.slice(1).map((a, i) => i < 3 ? tilde(a) : i === 5 ? "'" + a + "'" : a).join(' ')}   (merges saved scans into this run: kept days, retirements, conflicts)`);
  const merged = spawnSync(py, mergeArgs, { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (merged.status !== 0) throw new Error('keeping saved scan days failed: ' + String(merged.stderr).trim().split('\n').pop());
  const { retained, retired, conflicts, recount } = JSON.parse(merged.stdout);
  if (declared.size) for (const file of fs.readdirSync(runDir).filter(name => name.endsWith('.json') && withheld.has(name.slice(0, -5)))) {
    const target = path.join(runDir, file), data = readScan(target);
    if (data) writeFileAtomic(target, JSON.stringify(sanitizeSaved(data)));
  }
  for (const x of conflicts) audit('note', `${x.machine} is retired but answers as ${x.same_as}`);
  for (const x of retained) for (const u of x.units) audit('note', `${x.machine}: older ${u.day} ${u.provider} scan kept (higher API value, then tokens)`);
  on({ pct: 1, detail: 'done', counts });
  // Saved usage (including meter-only usage) stays left out regardless of scan age.
  const leftOut = savedLeftOut(keepDir, names, retirement, freshHosts);
  if (leftOut.length) audit('note', `saved machines with usage left out of this run: ${leftOut.join(', ')}`);
  fs.writeFileSync(cache, JSON.stringify(counts));
  fs.mkdirSync(keepDir, { recursive: true });
  for (const f of fs.readdirSync(runDir, { withFileTypes: true })) {
    if (!f.isFile() || !f.name.endsWith('.json') || retirement.some(r => f.name === r.machine + '.json')) continue;
    if ((f.name === 'local.json' || hosts.some(h => h.alias + '.json' === f.name && h.ok && !h.saved_at)) && !withheld.has(f.name.slice(0, -5))) copyFileAtomic(path.join(runDir, f.name), path.join(keepDir, f.name));
  }
  const sourceRoots = [];
  for (const machine of declared.keys()) {
    const data = readScan(path.join(runDir, machine + '.json'));
    const roots = coverageByMachine.get(machine) || data?.source_roots || unreadCoverage(HOME, rootsStore, machine, null, null, true, true).map(root => ({ ...root, status: root.lifecycle === 'retired' ? 'retired' : 'left_out', reasons: root.lifecycle === 'retired' ? [] : ['not_selected'], attempted_at: null }));
    if (unknown.has(machine)) for (const root of roots) root.reasons = [...new Set([...root.reasons, 'identity_unknown'])].sort();
    sourceRoots.push(...roots);
  }
  for (const root of sourceRoots) audit('source_root', JSON.stringify(Object.fromEntries(['id', 'machine_id', 'attempted_at', 'status', 'reasons', 'revision'].map(k => [k === 'id' ? 'root_id' : k, root[k]]))));
  return { runDir, counts, hosts, cached, left_out: leftOut, retained, retired, retirement, retirement_conflicts: conflicts, recount, started_at: startedAt,
    source_roots: sourceRoots, local_saved_only: !!localState, local_saved_scan_at: localState?.saved_at || null };
}

// ---------------------------------------------------------------- step 2: price every request, read the weekly meters
export async function analyse(runDir) {
  const py = ['python3', 'python'].find(has);
  audit('run', `${py} core/weekly.py ${tilde(runDir)}   (prices requests at API list rates, reads the weekly meters)`);
  const r = spawnSync(py, [path.join(ROOT, 'core', 'weekly.py'), runDir], { env: { ...process.env, WORTHIT_OUT: HOME }, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error('pricing failed: ' + String(r.stderr).trim().split('\n').pop());
  const wk = path.join(HOME, 'weeks'), dir = fs.readdirSync(wk).filter(x => /^\d{4}-/.test(x)).sort().pop();
  const f = path.join(wk, dir, 'report.json'); audit('write', tilde(f));
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

// ---------------------------------------------------------------- step 3: git activity
// Automagik's usagemeter is a different program that shares a name with this package's second npm name: never mistake one for the other
const isWorthit = p => { try { const r = fs.realpathSync(p); return /worthit\.mjs$/.test(r) || r.startsWith(ROOT + path.sep) || /^#!.*node/.test(fs.readFileSync(r, 'utf8').slice(0, 80)) && /worthit/.test(fs.readFileSync(r, 'utf8').slice(0, 4000)); } catch { return true; } };
async function meterBin(on) {
  for (const c of [spawnSync('which', ['usagemeter'], { encoding: 'utf8' }).stdout.trim(), path.join(os.homedir(), '.local/bin/usagemeter'), path.join(HOME, 'bin', 'usagemeter')]) if (c && fs.existsSync(c) && !isWorthit(c)) return { bin: c, downloaded: false };
  // not installed: take the build the signed meter lane points to, and check its sha256 before running it
  on({ pct: .05, detail: 'downloading usagemeter (Automagik\'s open-source token meter)' });
  audit('net', 'GET ' + LANE);
  const lane = await (await fetch(LANE)).json();
  const key = `${process.platform}-${process.arch === 'arm64' ? (process.platform === 'darwin' ? 'arm64' : 'aarch64') : 'x86_64'}`, a = lane.assets && lane.assets[key];
  if (!a) throw new Error('no usagemeter build for ' + key);
  audit('net', 'GET ' + a.url); const buf = Buffer.from(await (await fetch(a.url)).arrayBuffer());
  const sum = crypto.createHash('sha256').update(buf).digest('hex'); if (sum !== a.sha256) throw new Error('usagemeter download failed its checksum');
  const bin = path.join(HOME, 'bin', 'usagemeter'); fs.mkdirSync(path.dirname(bin), { recursive: true }); fs.writeFileSync(bin, buf, { mode: 0o755 });
  audit('write', `${tilde(bin)}  (usagemeter ${lane.version}, sha256 ${sum.slice(0, 16)}… verified)`);
  return { bin, downloaded: true, version: lane.version };
}
// Every gh child gets plain output: gh colours header names and account names even on a pipe when CLICOLOR_FORCE is
// set, and GH_FORCE_TTY makes it act as if on a terminal (#185). A copy of this process's environment; ours is not changed.
const ghEnv = () => { const env = { ...process.env, NO_COLOR: '1', CLICOLOR: '0', CLICOLOR_FORCE: '0' }; delete env.GH_FORCE_TTY; return env; };
const runOut = (cmd, args, ms) => new Promise(resolve => {
  let out = '', stderr = '', timedOut = false;
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...(cmd === 'gh' ? { env: ghEnv() } : {}) });
  const timer = setTimeout(() => { timedOut = true; p.kill(); }, ms);
  p.stdout.on('data', chunk => { out += chunk; });
  // Keep only enough of the private diagnostic to classify the failure.
  p.stderr.on('data', chunk => { if (stderr.length < 8192) stderr += chunk.toString().slice(0, 8192 - stderr.length); });
  p.on('error', () => { clearTimeout(timer); resolve({ out: '', code: 1, stderr, timedOut }); });
  p.on('close', code => { clearTimeout(timer); resolve({ out, code, stderr, timedOut }); });
});
function readFailure({ stderr, timedOut, error }) {
  if (timedOut || error?.code === 'ETIMEDOUT' || /\b(?:timed out|i\/o timeout|context deadline exceeded)\b/i.test(stderr)) return 'timeout';
  if (/\b(?:HTTP(?:\/\d+(?:\.\d+)?| status)?[ :]+429|too many requests|secondary rate limit|rate limit (?:exceeded|reached))\b/i.test(stderr)) return 'rate_limited';
  if (/\b(?:HTTP(?:\/\d+(?:\.\d+)?| status)?[ :]+401|401 unauthorized|bad credentials|invalid token|token is required|invalid username, password or token|failed to log in)\b/i.test(stderr)) return 'auth';
  if (/\bonly the first 1000 search results are available\b/i.test(stderr)) return 'page_limit';
  return 'read_failed';
}
// `gh api -i` writes each page's status line and headers (CRLF, ending in a blank line) before that page's body.
// Returns the pages in order, each { head, lines } (head names lowercased; a body with no header block before it,
// as without -i, is one page with head null), and the last page's head. Blank lines are not kept. The status and
// header lines are matched without ANSI escapes (a forced-colour gh writes `ESC[1;34mName ESC[m: value`); body lines are kept as written.
const ANSI = /\x1b\[[0-?]*[ -\/]*[@-~]/g;
function ghPages(out) {
  const pages = []; let page = null, head = null;
  for (const raw of String(out).split('\n')) {
    const line = raw.replace(/\r$/, ''), plain = line.replace(ANSI, ''), status = /^HTTP\/[\d.]+ (\d{3})\b/.exec(plain);
    if (status) { head = { status: +status[1] }; pages.push(page = { head, lines: [] }); continue; }
    if (head) { const h = /^([A-Za-z0-9-]+):\s?(.*)$/.exec(plain); if (h) head[h[1].toLowerCase()] = h[2]; else head = null; continue; }
    if (!line) continue;
    if (!page) pages.push(page = { head: null, lines: [] });
    page.lines.push(line);
  }
  return { pages, last: pages.length ? pages[pages.length - 1].head : null };
}
const rateLimited = h => !!h && (h.status === 429 || h.status === 403 && (h['retry-after'] != null || h['x-ratelimit-remaining'] === '0'));
// how long GitHub asks to wait, or null when the answer does not say: Retry-After, and x-ratelimit-reset only when
// x-ratelimit-remaining is 0 (an exhausted bucket opens at its reset; with both, the later one). A secondary limit with
// neither asks for at least a minute, past the cap: no wait. `due` (ms until the later deadline) is what the cap is
// compared with; `sleep` adds a second past a reset, since the reset is in whole seconds.
function rateWait(h) {
  if (!rateLimited(h)) return null;
  const due = [], sleep = [1000], after = h['retry-after']?.trim(), reset = Number(h['x-ratelimit-reset']);
  if (after) { const ms = /^\d+$/.test(after) ? +after * 1000 : Date.parse(after) - Date.now(); if (Number.isFinite(ms)) { due.push(ms); sleep.push(ms); } }
  if (reset > 0 && h['x-ratelimit-remaining'] === '0') { const ms = reset * 1000 - Date.now(); due.push(ms); sleep.push(ms + 1000); }
  return due.length ? { due: Math.max(0, ...due), sleep: Math.max(...sleep) } : null;
}
// what a merged pull request was, read from its title prefix (feat:, fix(scope):, docs!: ...): the convention most repositories already follow
const KIND_ALIAS = { feature: 'feat', features: 'feat', bugfix: 'fix', hotfix: 'fix', bug: 'fix', doc: 'docs', tests: 'test', performance: 'perf', deps: 'chore', dep: 'chore', release: 'chore' };
export const KINDS = { feat: 'features', fix: 'fixes', docs: 'docs', test: 'tests', chore: 'chores', ci: 'ci', refactor: 'refactors', perf: 'performance', build: 'build', style: 'style', revert: 'reverts', other: 'no prefix' };
export const kindOf = title => { const m = /^\s*\[?([a-z]+)\]?\s*(\([^)]*\))?\s*!?\s*:/i.exec(String(title || '')); if (!m) return 'other'; const k = KIND_ALIAS[m[1].toLowerCase()] || m[1].toLowerCase(); return KINDS[k] && k !== 'other' ? k : 'other'; };
export async function git(cfg, on) {
  const rootPolicy = cfg.rootPolicy || sourceRootPolicy(HOME, cfg.hosts || []);
  const savedOnlyLocal = rootPolicy.withheld.has('local');
  const since = Date.now() - 14 * DAY, histFrom = Date.now() - PR_HISTORY_MS, meterRows = [], commits = new Map(), src = { github: 0, meter: 0, gitea: 0, gitlab: 0 }; let repos = 0, meter = null;
  const answers = [], answer = (source, metrics, reason = null) => {
    answers.push({ source, answered: reason === null, metrics, ...(reason ? { reason } : {}) });
    audit('note', `git source ${source}: ${reason ? 'FAILED' : 'answered'} (${metrics.join(', ')})${reason ? ' ' + reason : ''}`);
    if (reason) console.error(`${process.stderr.isTTY ? '\r\x1b[K' : ''}worthit: git source did not answer (${reason})`);
  };
  let meterFailure = savedOnlyLocal ? 'withheld' : 'read_failed', storeFailure = meterFailure, logFailure = null;
  let recentNoCheckout = false;
  try {
    const dirs = [];
    try {
      if (savedOnlyLocal) throw new Error('declared-root machine uses saved usage only; meter sync/store and local repository discovery withheld');
      meter = await meterBin(on);
      on({ pct: .15, detail: 'usagemeter sync · reading new usage into its local store' });
      audit('run', `${tilde(meter.bin)} sync --no-publish --budget-secs 20`);
      const sync = await runOut(meter.bin, ['sync', '--no-publish', '--budget-secs', '20'], 90000);
      if (sync.code !== 0) audit('note', 'usagemeter sync did not complete; reading existing meter data, keeping stored PR and commit counts');
      audit('run', `${tilde(meter.bin)} status`);
      const status = spawnSync(meter.bin, ['status'], { encoding: 'utf8', timeout: 20000 });
      if (status.status !== 0) {
        meterFailure = storeFailure = readFailure(status);
        throw new Error('status did not answer');
      }
      const st = JSON.parse(status.stdout); meter.version = meter.version || st.version;
      const pending = st.pending_bytes > 0 || st.pending_files > 0;
      if (pending) audit('note', 'usagemeter sync has pending files; reading existing meter data, keeping stored PR and commit counts');
      const db = path.join(st.state_dir, 'meter.db'); audit('read', tilde(db) + '  (tables pr, cwd_repo; read-only)');
      const d = new DatabaseSync(db, { readOnly: true });
      const seen = new Set(), candidates = new Set();
      try {
        for (const r of d.prepare('select repo, pr, merged_ms from pr where merged_ms >= ?').all(histFrom)) meterRows.push([(r.repo + '#' + r.pr).toLowerCase(), r.merged_ms]);
        for (const r of d.prepare('select repo, cwd from cwd_repo where repo is not null order by checked_ms desc').all()) {
          candidates.add(r.repo); if (seen.has(r.repo) || !r.cwd || !fs.existsSync(r.cwd)) continue;
          seen.add(r.repo); dirs.push(r.cwd);
        }
        const missing = [...candidates].filter(repo => !seen.has(repo));
        if (missing.length) {
          audit('note', `${missing.length} repos have no checkout left; their commits from earlier runs are kept while the repo had a session in the last 14 days`);
          // Exact sessions cover known context IDs; main Claude transcripts may hold only cwd.
          // Their file mtime is an additional conservative witness of recent repo use.
          try {
            const recent = d.prepare(`SELECT DISTINCT c.repo FROM sessions s JOIN files f
              ON f.source = s.harness AND COALESCE(json_extract(f.ctx, '$.session'), json_extract(f.ctx, '$.codex.thread')) = s.session
              JOIN cwd_repo c ON c.cwd = COALESCE(json_extract(f.ctx, '$.cwd'), json_extract(f.ctx, '$.codex.cwd'))
              WHERE s.last_ms >= ? AND s.first_ms <= ?
              UNION SELECT c.repo FROM files f JOIN cwd_repo c
              ON c.cwd = COALESCE(json_extract(f.ctx, '$.cwd'), json_extract(f.ctx, '$.codex.cwd'))
              WHERE f.mtime_ms >= ?`).all(since, Date.now(), since);
            recentNoCheckout = recent.some(r => missing.includes(r.repo));
          } catch {
            recentNoCheckout = true;
            audit('note', 'no-checkout recency query unavailable; stored commits kept conservatively, readable checkouts still counted');
          }
        }
        storeFailure = null;
        meterFailure = sync.code !== 0 ? readFailure(sync) : pending ? 'read_failed' : null;
      } finally { d.close(); }
    } finally { cfg.onMeterDone?.(); }
    repos = dirs.length;
    dirs.forEach((cwd, i) => { on({ pct: .3 + .4 * i / Math.max(1, dirs.length), detail: 'git log · ' + tilde(cwd) }); audit('run', `git -C ${tilde(cwd)} log --all --since="14 days ago" --format="%H %ct"`);
      const result = spawnSync('git', ['-C', cwd, 'log', '--all', '--since=14 days ago', '--format=%H %ct'], { encoding: 'utf8', timeout: 8000, maxBuffer: 64 << 20 });
      if (result.status !== 0) logFailure ??= readFailure(result);
      for (const l of (result.stdout || '').split('\n')) { const [hh, ct] = l.split(' '); if (hh && ct) commits.set(hh, +ct * 1000); } });
  } catch (e) { audit('note', 'usagemeter not used: ' + e.message); }
  answer('usagemeter', ['prs', 'commits'], meterFailure);
  answer('git log', ['commits'], storeFailure ?? logFailure);
  // Merged pull requests, with what each one was, live in ~/.worthit/worthit.db (table pr_kind): each run only asks the forges for what is new.
  const fresh = []; let db = null;
  fs.mkdirSync(HOME, { recursive: true });
  db = openStore(path.join(HOME, 'worthit.db'));
  if (storeSchemaVersion(db) <= 1)
    db.exec('CREATE TABLE IF NOT EXISTS pr_kind (key TEXT PRIMARY KEY, merged_ms INTEGER, kind TEXT); CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)');
  const mv = k => db.prepare('SELECT v FROM meta WHERE k = ?').get(k)?.v ?? null;
  const sv = (k, v) => db.prepare('INSERT OR REPLACE INTO meta (k,v) VALUES (?,?)').run(k, String(v));
  const dv = (...keys) => { for (const k of keys) db.prepare('DELETE FROM meta WHERE k = ?').run(k); };
  const keep = rows => {
    fresh.push(...rows);
    const insert = db.prepare('INSERT OR REPLACE INTO pr_kind (key,merged_ms,kind) VALUES (?,?,?)');
    db.exec('BEGIN');
    try {
      for (const row of rows) insert.run(...row);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  const optional = cli => {
    if (has(cli)) return true;
    audit('note', `${cli} CLI not found: source skipped`); return false;
  };
  if (optional('gh')) {                                             // GitHub: PRs you authored that merged, with their titles
    on({ pct: .75, detail: 'GitHub · your merged pull requests (gh search)' });
    const iso = t => new Date(t).toISOString().slice(0, 19) + 'Z';
    // one search answers at most 1,000 rows: a range that fills it, or whose answer is short of its total_count or
    // says incomplete_results, is asked again in halves, newer half first; a half that fails ends the range
    // every github.com account logged in to gh is you (the active one first): each is asked, and each keeps its own mark of how far back it got
    audit('run', 'gh auth status --hostname github.com   (reads the gh login; may contact github.com to check the token)');
    const st = spawnSync('gh', ['auth', 'status', '--hostname', 'github.com'], { encoding: 'utf8', timeout: 10000, env: ghEnv() });
    const txt = (st.stdout || '') + '\n' + (st.stderr || '');
    const logins = [...txt.matchAll(/Logged in to github\.com account (\S+)[^\n]*\n\s*- Active account: (true|false)/g)];
    const authors = [...new Set([
      ...logins.sort((a, b) => (b[2] === 'true') - (a[2] === 'true')).map(x => x[1]),
      ...[...txt.matchAll(/Logged in to github\.com as (\S+)/g)].map(x => x[1]),
    ])];
    const loggedOut = st.status != null && !authors.length && /You are not logged into any (?:GitHub hosts|accounts(?: on github\.com)?)/i.test(txt);
    if (loggedOut) audit('note', 'gh has no logged-in account: source skipped');
    else if (st.status !== 0 || !authors.length) answer('gh discovery', ['prs'], readFailure({ stderr: txt, error: st.error }));
    if (authors.length) audit('net', 'api.github.com/search/issues (through your gh login)');
    const hasLegacyGh = mv('gh_kind_owner') != null || mv('gh_kind_from_ms') != null || mv('gh_kind_fetched_ms') != null;
    if (hasLegacyGh && authors.length) audit('note', 'legacy unscoped gh watermark has no recorded author: ignoring it and backfilling per-account watermarks');
    let allGhAnswered = st.status === 0 && authors.length > 0;
    // gh asks every author's search on the active login's token, so all accounts share one search limit (30 a minute).
    // A rate-limited answer that says when it resets (Retry-After, or x-ratelimit-reset with x-ratelimit-remaining 0) is
    // waited for once per run when that is at most 60 s away, then asked once more (#185). WORTHIT_TEST_WAIT_CAP_MS only shortens the cap, for the fixtures.
    const waitCap = Math.min(60000, Number(process.env.WORTHIT_TEST_WAIT_CAP_MS) || 60000);
    let waited = false;
    for (const [ai, au] of authors.entries()) { const kFrom = 'gh_kind_from_ms:' + au, kAt = 'gh_kind_fetched_ms:' + au;
    let reason = null, found = 0;
    const range = async (a, b, retried = false) => { audit('net', `gh api search/issues q="is:pr is:merged author:${au} merged:${iso(a)}..${iso(b)}" --paginate`);
      // each page prints one `#page <total_count> <incomplete_results>` line, then its rows
      const o = await runOut('gh', ['api', '-X', 'GET', 'search/issues', '-f', `q=is:pr is:merged author:${au} merged:${iso(a)}..${iso(b)}`, '-f', 'per_page=100', '--paginate', '-q', '"#page\\t\\(.total_count)\\t\\(.incomplete_results)", (.items[] | [.repository_url, .number, .pull_request.merged_at, .title] | @tsv)', '-i'], 90000);   // -i: each page's status and headers
      const { pages, last } = ghPages(o.out);
      // success needs exactly one `#page <total_count> <true|false>` line per page, with nothing more on it
      const got = new Map(); let total = 0, incomplete = false, odd = !pages.length;
      for (const page of pages) { let marks = 0;
        for (const l of page.lines) { const [url, n, at, ...ti] = l.split('\t');
          if (url === '#page') { marks++; if (ti.length || !/^\d+$/.test(n) || !['true', 'false'].includes(at)) odd = true; else { total = Math.max(total, +n); incomplete ||= at === 'true'; } continue; }
          if (!url || !at) continue; const k = ('github.com/' + url.split('/repos/')[1] + '#' + n).toLowerCase(); got.set(k, [k, Date.parse(at), kindOf(ti.join(' '))]); }
        if (marks !== 1) odd = true; }
      const rows = [...got.values()];
      if (o.code !== 0) {
        const failure = rateLimited(last) ? 'rate_limited' : readFailure(o), w = failure === 'rate_limited' ? rateWait(last) : null;
        if (retried) return 'rate_limited';   // the one retry after a rate-limit wait: a retry that exits non-zero keeps the class
        if (w == null) return failure;
        if (waited || w.due > waitCap) { audit('note', `GitHub search rate limited: ${waited ? 'this run already waited once' : `the limit resets in ${Math.ceil(w.due / 1000)}s, past the ${waitCap / 1000}s cap`}; not waiting`); return failure; }
        waited = true;
        const line = `worthit: git source rate_limited: waiting ${Math.ceil(w.sleep / 1000)}s once, then asking again`;
        audit('note', line.replace(/^worthit: /, ''));
        console.error(`${process.stderr.isTTY ? '\r\x1b[K' : ''}${line}`);
        await new Promise(resolve => setTimeout(resolve, w.sleep));
        return range(a, b, true);
      }
      if (odd || rows.some(r => !Number.isFinite(r[1]))) return 'read_failed';
      const capped = rows.length >= 1000 || total > 1000, short = incomplete || rows.length < total;
      if ((capped || short) && b - a > DAY) { const mid = a + Math.floor((b - a) / 2); return await range(mid, b) ?? await range(a, mid); }
      if (capped) return 'page_limit';
      if (short) return 'read_failed';
      keep(rows); found += rows.length; return null; };
    // newest first; returns how far back it got. A range is one search (100 rows a page): it is split only when the rate
    // of the range already asked predicts more than 800 rows, so a quiet history is one request, not one per week.
    const slices = async (from, to, perMs = 0) => { const n = Math.max(1, Math.ceil((to - from) * perMs / 800)), width = Math.ceil((to - from) / n);
      let done = to; for (let b = to; b > from; b -= width) { const a = Math.max(from, b - width); reason = await range(a, b); if (reason) break; done = a; } return done; };
    const boundary = mv(kFrom), cov = boundary == null ? null : Number(boundary), fetched = Number(mv(kAt)), now0 = Date.now();
    const recentFrom = cov != null && fetched ? Math.max(cov, fetched - DAY) : since, got = await slices(recentFrom, now0);
    if (got <= recentFrom) { sv(kAt, now0); let from = cov != null && fetched ? cov : recentFrom;
      if (from > histFrom) { on({ pct: .8, detail: `GitHub · earlier weeks of merged pull requests${ai ? ' by ' + au : ''} (asked once, then kept)` }); from = await slices(histFrom, from, found / Math.max(DAY, now0 - recentFrom)); }   // an unanswered range (rate limit) is asked again on the next run
      sv(kFrom, from); }
    else audit('note', `gh search did not answer for ${au}: using the pull requests already stored`);
    if (reason) allGhAnswered = false;
    answer('gh:' + au, ['prs'], reason);
    }
    if (hasLegacyGh && allGhAnswered) dv('gh_kind_from_ms', 'gh_kind_fetched_ms', 'gh_kind_owner');
  }
  // Optional forges are skipped only when absent or explicitly logged out. Unusable discovery and failed logged-in requests remain uncovered.
  // A few bounded calls per forge (your own merged pull requests), not one per repository; later runs only ask for what changed since the last one.
  const forge = async (name, cli, id, argsFor, pick, pageSize) => { const source = cli === 'tea' ? 'tea' : id.replace(/^gitlab:/, 'glab:'); on({ pct: .9, detail: `${name} · your merged pull requests (${cli})` });
    const last = mv('forge_fetched_ms:' + id), from = new Date(last ? Math.max(histFrom, last - DAY) : histFrom).toISOString(), t0 = Date.now(), rows = [];
    for (let page = 1; page <= 60; page++) { const args = argsFor(page, from); audit('net', `${cli} ${args.join(' ')}`); const o = await runOut(cli, args, 30000); let list = null; try { list = JSON.parse(o.out); } catch { /* not JSON */ }
      if (o.code !== 0 || !Array.isArray(list)) {
        audit('note', `${name}: no usable answer from logged-in ${cli}: using the pull requests already stored`);
        keep(rows);
        let reason;
        if (o.code !== 0) reason = readFailure(o);
        // tea -i writes the status line before the headers, even when an HTTP error exits zero.
        else if (cli === 'tea') reason = readFailure({ stderr: o.stderr.split('\n', 1)[0] });
        else reason = readFailure({ stderr: typeof list?.message === 'string' ? list.message : '' });
        answer(source, ['prs'], reason);
        return;
      }
      for (const x of list) { let r = null; try { r = pick(x); } catch { /* odd row */ } if (r && r[1] >= histFrom) rows.push(r); }
      if (list.length < pageSize) { keep(rows); sv('forge_fetched_ms:' + id, t0); answer(source, ['prs']); return; } }
    keep(rows); answer(source, ['prs'], 'page_limit'); };
  let teaHosts = [];
  if (optional('tea')) {
    audit('run', 'tea login list --output json   (local login inventory)');
    const st = spawnSync('tea', ['login', 'list', '--output', 'json'], { encoding: 'utf8', timeout: 20000 });
    let logins; try { logins = JSON.parse(st.stdout); } catch { /* malformed inventory */ }
    if (st.status !== 0 || !Array.isArray(logins) || logins.some(x => !x || !x.name || typeof x.url !== 'string' || typeof x.user !== 'string')) answer('tea discovery', ['prs'], st.status !== 0 ? readFailure(st) : 'read_failed');
    else if (!logins.length) audit('note', 'tea has no logged-in account: source skipped');
    else {
      teaHosts = logins.map(x => { try { return new URL(x.url).host.toLowerCase(); } catch { return ''; } });
      await forge('Gitea', 'tea', 'gitea', (page, from) => ['api', '-i', `/repos/issues/search?type=pulls&state=closed&created=true&since=${from}&limit=50&page=${page}`],
    x => { if (!x.pull_request?.merged || !x.pull_request.merged_at) return null; const url = new URL(x.html_url); return [(url.host + '/' + url.pathname.split('/pulls/')[0].replace(/^\//, '') + '#' + x.number).toLowerCase(), Date.parse(x.pull_request.merged_at), kindOf(x.title)]; }, 50);
    }
  }
  let glHosts = [];
  if (optional('glab')) {
    const st = spawnSync('glab', ['auth', 'status'], { encoding: 'utf8', timeout: 20000,
      env: { ...process.env, GLAB_CHECK_UPDATE: 'false', GLAB_SHOW_WHATS_NEW: 'false' } });
    const blocks = []; let malformed = false, noInstances = false;
    const unreadable = line => { malformed = true; audit('note', `glab discovery could not read line: ${line.trim()}`); };
    // glab prints unindented host keys and indents their messages by two spaces.
    // Keep the exact key for --hostname; glab rejects port keys before making a request.
    for (const stream of [st.stdout || '', st.stderr || '']) {
      let cur = null, footer = false;
      for (const raw of stream.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)) {
        const line = raw.trimEnd();
        if (!line || /^ +ERROR$/.test(line)) continue;
        if (/^\s*[Xx✗×] could not authenticate to one or more of the configured GitLab instances\.?$/.test(line)) { cur = null; continue; }
        if (/^\s*no GitLab instances have been authenticated with glab; run .+ to authenticate\.?$/i.test(line)) { noInstances = true; cur = null; continue; }
        if (/^[!⚠] Token is from environment variable \w+\. This takes precedence over tokens stored in config or keyring\.$/.test(line)) { footer = true; cur = null; continue; }
        if (footer && /^  (Run .+ to find the source:|A plain path means it is set in your environment)/.test(line)) continue;
        if (/^\s/.test(line)) {
          if (cur && /^  (?:[✓x!] |  )/.test(line)) cur.body += '\n' + line;
          else unreadable(line);
          continue;
        }
        cur = null; footer = false;
        // Host keys are opaque glab configuration keys, not DNS names to normalize.
        if (/\s/.test(line)) unreadable(line);
        else { cur = { host: line, body: '' }; blocks.push(cur); }
      }
    }
    // A token-less default host can make glab exit 1 while other hosts answer.
    let failed = malformed || !!st.error || st.signal != null || st.status == null || (!blocks.length && !noInstances);
    for (const { host, body } of blocks) {
      const loggedIn = /Logged in to\s+/i.test(body), noToken = /No token found/i.test(body);
      const error = /API call failed:|could not read the token:|failed to initialize api client:/i.test(body);
      if (noToken && !loggedIn) audit('note', `glab ${host} has no token: skipped as a source`);
      else if (error || !loggedIn || noToken) { failed = true; audit('note', `glab discovery could not read authenticated block for line: ${host}`); }
      else if (!glHosts.includes(host)) glHosts.push(host);
    }
    if (!blocks.length && !failed) audit('note', 'glab has no authenticated instance: skipped as a source');
    if (failed) answer('glab discovery', ['prs'], readFailure({ stderr: `${st.stdout || ''}\n${st.stderr || ''}`, error: st.error }));
    audit('run', 'glab auth status' + `   (GitLab hosts you are logged in to: ${glHosts.join(', ') || 'none'}; discovery may contact gitlab.com even without a token)`);
  }
  for (const host of glHosts) await forge('GitLab', 'glab', 'gitlab:' + host, (page, from) => ['api', '--hostname', host, `merge_requests?scope=created_by_me&state=merged&updated_after=${from}&per_page=100&page=${page}`],
    x => x.merged_at ? [(host + '/' + ((x.references && x.references.full) || x.web_url)).toLowerCase(), Date.parse(x.merged_at), kindOf(x.title)] : null, 100);
  // every forge row of the last 12 weeks (stored + this run); the last 14 days of them join the usagemeter rows
  let provenFrom = histFrom, provenTo = Infinity;      // between these two every account and forge the store knows was asked for its merged pull requests
  let rows = fresh; if (db) { for (const { v } of db.prepare("SELECT v FROM meta WHERE k LIKE 'gh_kind_from_ms:%'").all()) provenFrom = Math.max(provenFrom, Number(v)); for (const { v } of db.prepare("SELECT v FROM meta WHERE k LIKE 'gh_kind_fetched_ms:%' OR k LIKE 'forge_fetched_ms:%'").all()) provenTo = Math.min(provenTo, Number(v)); try { rows = db.prepare('SELECT key, merged_ms, kind FROM pr_kind WHERE merged_ms >= ?').all(histFrom).map(r => [r.key, r.merged_ms, r.kind || 'other']); } catch { provenFrom = Infinity; /* keep this run's rows: they prove no older day */ } try { db.close(); } catch { /* closed */ } }
  // Delivery 1's Gitea keys omitted the host. An overlap cannot prove which host
  // the old row belonged to. Keep it stored, omit the potentially repeated count,
  // and expose a PR floor instead of inventing an alias (even with one new host).
  const qualifiedGitea = rows.filter(([k]) => !k.startsWith('gitea/') && !k.startsWith('github.com/') && /#\d+$/.test(k) && projectFromKey(k));
  const legacyOverlap = new Set(rows.filter(([k, t]) => k.startsWith('gitea/') && qualifiedGitea.some(([q, qt]) => qt === t && q.slice(q.indexOf('/') + 1) === k.slice(6))).map(([k]) => k));
  if (legacyOverlap.size) {
    audit('note', `ambiguous legacy Gitea identities: ${legacyOverlap.size} overlapping hostless rows kept in pr_kind, excluded from this run's physical counts; no host inferred`);
    answer('gitea legacy identities', ['prs'], 'ambiguous_identity');
    rows = rows.filter(([k]) => !legacyOverlap.has(k));
  }
  // GitLab numbers merge requests !N; the usagemeter store keeps a bare number, read above as repo#N (#176).
  // Only that meter row is rekeyed, and only on GitLab evidence for its own repository: a forge !N row for the same
  // full path, or glab logged in to its literal host when no other forge claims that host. Forge rows keep their keys.
  // The host inference needs a qualified key, host/namespace/project: a legacy hostless owner/repo#N names an owner,
  // not a host, and keeps #N for the pull-request join below.
  const repoOf = k => k.replace(/[#!]\d+$/, ''), hostOf = k => k.split('/')[0];
  const qualified = repo => { const parts = repo.split('/'); return parts.length >= 3 && parts.every(Boolean); };
  const mrRepos = new Set(rows.filter(([k]) => /!\d+$/.test(k)).map(([k]) => repoOf(k)));
  const prRepos = new Set(rows.filter(([k]) => /#\d+$/.test(k)).map(([k]) => repoOf(k)));
  const otherHosts = new Set(['github.com', ...teaHosts, ...[...prRepos].map(hostOf)]), glabHosts = new Set(glHosts.map(h => h.toLowerCase()));
  const isMergeRequest = repo => !prRepos.has(repo) && (mrRepos.has(repo) || qualified(repo) && glabHosts.has(hostOf(repo)) && !otherHosts.has(hostOf(repo)));
  const tail = k => k.slice(k.lastIndexOf('/')), kinds = new Map(rows.map(([k, t, kind]) => [k, [t, kind]]));
  // Every merged pull request since `from`, once. `twice` is when the meter rows were merged that a build before #176 counted
  // beside their own forge row: what it would have shown is prs plus twice.
  const mergedSince = from => {
  const prs = new Map(), src = { github: 0, meter: 0, gitea: 0, gitlab: 0 }, twice = [];
  for (const [k, t] of meterRows) if (t >= from && !legacyOverlap.has(k) && !prs.has(k)) { prs.set(k, t); src.meter++; }
  const forgeKeys = new Set(rows.filter(([, t]) => t >= from).map(([k]) => k));
  for (const [k, t] of [...prs]) { if (!/#\d+$/.test(k) || !isMergeRequest(repoOf(k))) continue;
    const key = k.replace(/#(\d+)$/, '!$1'); prs.delete(k);
    if (forgeKeys.has(key)) { src.meter--; twice.push(t); }      // a forge row holds this merge request: its row is the one counted
    else prs.set(key, t); }
  // A merge request matches only its own host, full path and number: the owner-rename join is for #N pull requests.
  const fromMeter = new Map(); for (const [k, t] of prs) if (!k.includes('!')) fromMeter.set(tail(k), [...(fromMeter.get(tail(k)) || []), [k, t]]);
  for (const [k, t] of rows) { if (t < from) continue;
    const m = (fromMeter.get(tail(k)) || []).find(([mk, mt]) => mk !== k && prs.has(mk) && Math.abs(mt - t) < 3600e3);      // same repo name, same number, merged within the hour: one pull request the usagemeter store holds under an older owner name
    if (m) { prs.delete(m[0]); src.meter--; }
    if (!prs.has(k)) src[k.startsWith('github.com/') ? 'github' : k.includes('#') ? 'gitea' : 'gitlab']++; prs.set(k, t); }
  return { prs, src, twice }; };
  const { prs, src: counted } = mergedSince(since), all = mergedSince(histFrom); Object.assign(src, counted);
  for (const [k, t] of prs) if (!kinds.has(k)) kinds.set(k, [t, 'other']);      // a pull request only the usagemeter store knows has no title here
  on({ pct: 1, detail: 'done' });
  const coverage = { sources: answers, prs: answers.filter(x => x.metrics.includes('prs')).every(x => x.answered), commits: !recentNoCheckout && answers.filter(x => x.metrics.includes('commits')).every(x => x.answered) };
  const project_prs = [...prs].map(([key, merged_ms]) => ({ key, merged_ms }));
  const windowEnd = Date.now();
  let delivery_evidence_counts = null;
  const delivery_evidence = await collectDeliveryEvidence(project_prs, { storeFile: path.join(HOME, 'worthit.db'), run: runOut, audit, enabled: cfg.git !== false, start: windowEnd - 7 * DAY, end: windowEnd, onCounts: c => { delivery_evidence_counts = c; } });
  return { coverage, project_prs, delivery_evidence, delivery_evidence_counts, windowEnd, prs: [...prs.values()], pr_days: { from: provenFrom, to: provenTo, merged: [...all.prs.values()], twice: all.twice }, kinds: [...kinds.values()], commits: [...commits.values()], repos, src, meter: meter && { version: meter.version, downloaded: meter.downloaded } };
}

// ---------------------------------------------------------------- shape the data the dashboard draws
const PLAN = { claude: { plan: 'Claude Ultra', tool: 'Claude Code', color: C.cl }, google: { plan: 'Google AI Ultra', tool: 'Antigravity', color: C.go }, codex: { plan: 'ChatGPT Pro', tool: 'Codex', color: C.cx } };
const hasProvenPlanAccount = ({ provider, account }) =>
  provider !== 'google' || ![null, undefined, '', 'unknown', 'unattributed'].includes(account);
// unusual events (provider resets, limit changes, launches): a plain list kept in the repo, core/events.csv
const isOpenModel = n => /deepseek|glm|kimi|^k\d|qwen|llama|mistral|gemma|minimax|^alex(-|$)/i.test(n);   // every alex model is open-weight (#253)
// usage whose model was not recorded (#191): neither open nor closed in the model mix (#212)
const isUnrecordedModel = n => n === 'unknown';
const isClosedModel = n => !isOpenModel(n) && !isUnrecordedModel(n);
const modelName = m => String(m || '?').toLowerCase().replace(/^claude-/, '');
// a recorded name that only normalizes to the sentinel (claude-unknown, Unknown) keeps its recorded spelling (#212)
const mixName = m => m !== 'unknown' && isUnrecordedModel(modelName(m)) ? String(m) : modelName(m);
function loadEvents() {
  let text; try { text = fs.readFileSync(path.join(ROOT, 'core', 'events.csv'), 'utf8'); } catch { return []; }
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) { const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (ch !== '\r') cell += ch; }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter(r => r.length >= 5).map(r => Object.fromEntries(head.map((k, i) => [k, r[i] || ''])));
}
const isoWeek = t => { const d = new Date(t); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + 3 - (d.getUTCDay() + 6) % 7); const y = d.getUTCFullYear(), w1 = new Date(Date.UTC(y, 0, 4)); return y + '-W' + String(1 + Math.round(((d - w1) / DAY - 3 + (w1.getUTCDay() + 6) % 7) / 7)).padStart(2, '0'); };
const pctChange = (a, b) => b > 0 ? roundPercent(100 * (a - b) / b) : null;
const dayKey = t => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const TITLES = ['Apprentice', 'Builder', 'Shipper', 'Operator', 'Conductor', 'Maestro', 'Orchestrator', 'Architect', 'Fleet Admiral'];
// the dollar mix holds priced models only (core/weekly.py summ); unpriced usage is named, never shown as a 0% share
const models = (mix, unpriced) => [...Object.entries(mix || {}).slice(0, 2).map(([k, v]) => `${k.replace('claude-', '').replace('gpt-', 'GPT-')} ${Math.round(v * 100)}%`), ...(unpriced ? ['unpriced usage not in this split'] : [])].join(', ');
const ft = n => n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : Math.round(n / 1e3) + 'K';

// Retained units cover a whole local day, including a day straddling the
// rolling week's start. Proof and checkpoint safety must use the same rule.
export function retainedUnitOverlapsWeek(unit, now) {
  const lo = new Date(unit.day + 'T00:00:00'), hi = new Date(lo); hi.setDate(hi.getDate() + 1);
  const start = now - 7 * DAY;
  return +lo <= now && +hi > start;
}

export function buildData(report, g, cfg, scanInfo) {
  // Keep the reporting window fixed while the forge requests are running.
  const now = g?.windowEnd ?? Date.now(), w1 = now - 7 * DAY, w0 = now - 14 * DAY;
  const act = (report.activity || []).map(a => ({ ...a, t: Date.parse(a.hour + ':00:00Z') }));
  const cur = act.filter(a => a.t >= w1 && a.t <= now), prev = act.filter(a => a.t >= w0 && a.t < w1), sum = (rows, f) => rows.reduce((s, a) => s + (a[f] || 0), 0);
  const d0 = new Date(now); d0.setHours(0, 0, 0, 0); const days = Array.from({ length: 7 }, (_, i) => d0.getTime() - (6 - i) * DAY), di = t => Math.floor((t - days[0]) / DAY);
  const perDay = (rows, f) => { const o = Array(7).fill(0); for (const a of rows) { const i = di(a.t); if (i >= 0 && i < 7) o[i] += a[f] || 0; } return o; };
  const names = days.map(t => new Date(t).toLocaleDateString('en-US', { weekday: 'short' }));
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0)); for (const a of act) { const i = di(a.t); if (i >= 0 && i < 7) heat[i][new Date(a.t).getHours()] += a.output || 0; }
  let pk = [0, 0, 0]; heat.forEach((r, i) => r.forEach((v, hh) => { if (v > pk[2]) pk = [i, hh, v]; })); const dsum = heat.map(r => r.reduce((s, v) => s + v, 0)), quiet = dsum.indexOf(Math.min(...dsum));

  // plans: this week's measured value of one full weekly limit
  // measured needs every machine's answer from this run: one that gave no answer (even with a saved scan standing in) or a saved machine with usage left out means use elsewhere may be missing
  const hs = scanInfo.hosts || [], missing = hs.filter(x => x.identity_unknown || x.saved_at || !(x.ok || x.same_as)).map(x => ({ machine: x.alias, saved_scan_at: x.saved_at || null })), leftOut = scanInfo.left_out || [];
  if (scanInfo.local_saved_only) missing.push({ machine: 'local', saved_scan_at: scanInfo.local_saved_scan_at || null });
  const metadataWarnings = [];
  const scanErrors = [], cacheErrors = [], seenErrAlias = new Set(), seenCacheAlias = new Set();
  for (const [hostKey, info] of Object.entries(report.hosts || report.scan_stats || {})) {
    if (!info || typeof info !== 'object') continue;
    const rawAlias = info.ssh_alias || hostKey.replace(/\.json$/, '');
    const machine = rawAlias === 'local' ? 'this machine' : rawAlias;
    for (const [kind, count] of Object.entries(info.optional_config_errors || {})) {
      if (['invalid_config', 'permission_denied', 'read_failed'].includes(kind) && Number.isSafeInteger(count) && count > 0)
        metadataWarnings.push(`${machine}: optional Antigravity configuration (${kind}, ${count})`);
    }
    // Not a scan error: the summaries database names folders, not usage, so only project attribution is a floor.
    for (const [kind, count] of Object.entries(info.project_attribution_warnings || {})) {
      if (!['missing_file', 'missing_table', 'unknown_layout', 'permission_denied', 'database_locked', 'read_failed'].includes(kind) || !Number.isSafeInteger(count) || count < 1) continue;
      const note = `${machine}: Antigravity project attribution only, conversation summaries unavailable (${kind}, ${count})`;
      metadataWarnings.push(note);
      audit('note', note);
    }
    const detail = diagnostics(info);
    if (detail.cache_error && !seenCacheAlias.has(rawAlias)) {
      seenCacheAlias.add(rawAlias);
      cacheErrors.push({ machine, error: detail.cache_error });
      audit('note', `${machine} scan cache disabled: ${detail.cache_error}`);
    }
    const { errors: errs, error_count: count } = detail;
    if (!errs.length && !(count > 0)) continue;
    if (seenErrAlias.has(rawAlias)) continue;
    seenErrAlias.add(rawAlias);
    scanErrors.push({ machine, errors: errs, error_count: count });
    audit('note', `${machine} scan error (${count}): ${errorDetail(detail)}`);
  }
  const retired = scanInfo.retirement || [], retained = scanInfo.retained || [];
  const sourceRoots = scanInfo.source_roots || [];
  const rootsPresent = sourceRoots.length > 0;
  const answered = !rootsPresent && !scanInfo.local_saved_only && !missing.length && !leftOut.length && (hs.length > 0 || !activeHosts(HOME, sshHosts().map(h => h.alias)).length);
  // Evaluate each rolling week separately: a current measured week cannot certify an older floor.
  const measuredAt = end => answered && !retirementBlocks(retired, end).length &&
    !retained.some(x => x.units.some(u => retainedUnitOverlapsWeek(u, end)));
  const affects = provider => scanErrors.some(row => {
    const known = row.errors.reduce((n, e) => n + e.count, 0);
    return known < row.error_count || row.errors.some(e => !e.provider || e.provider === provider);
  });
  const allMachines = measuredAt(now) && !scanErrors.length;
  const usageCompared = allMachines && measuredAt(w1);
  const pricedAt = end => measuredAt(end) && !scanErrors.length && !act.some(a => a.t >= end - 7 * DAY && (a.t < end || (end === now && a.t === end)) && a.has_unpriced);
  const pricedNow = pricedAt(now), pricedBefore = pricedAt(w1);
  // Ledger weeks carry no machine check. Only known retirement/lost-log blockers
  // justify historical proof; today's answers never certify a ledger week.
  const ledgerProofAt = end => retirementBlocks(retired, end).length ||
    retained.some(x => x.units.some(u => retainedUnitOverlapsWeek(u, end))) ? { proof: 'floor' } : {};
  let ledger = []; try { ledger = fs.readFileSync(path.join(HOME, 'weeks', 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { /* first run */ }
  // A daily observation certifies only its own stored value, never a ledger pool.
  // Read before this run replaces today's row; do not substitute a nearby day.
  const previousDay = new Date(now); previousDay.setDate(previousDay.getDate() - 7);
  let previousValues = [];
  if (fs.existsSync(path.join(HOME, 'worthit.db'))) {
    let db;
    try {
      db = openStore(path.join(HOME, 'worthit.db'), { readOnly: true });
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'plan_value'").get())
        previousValues = db.prepare('SELECT * FROM plan_value WHERE day = ?').all(dayKey(previousDay));
    } catch (e) { audit('note', 'previous plan value unavailable: ' + e.message); }
    finally { db?.close(); }
  }
  const day0 = new Date(w1).toISOString().slice(0, 10), events = loadEvents().filter(e => e.date_utc >= day0).map(e => ({ date: e.date_utc, provider: e.provider, type: e.type, title: e.title, confidence: e.confidence, source: e.source_url }));
  const plans = [];
  for (const key of ['claude', 'google', 'codex']) {
    const w = report.this_week && report.this_week[key]; if (!w || w.usd_per_full_week == null) continue;
    const clean = ledger.filter(r => r.provider === key && hasProvenPlanAccount(r) && r.quality === 'clean' &&
      r.usd_per_full_week != null && (!r.proof || ['measured','floor'].includes(r.proof)));
    const inside = (a, b) => a !== b && a.reset === b.reset && String(a.start) >= String(b.start) && String(a.end) <= String(b.end) && (b.usd_measured || 0) >= (a.usd_measured || 0);
    const acc = {}; for (const r of clean) {      // a stretch recorded before two machines' lines were joined sits inside the joined one
      // weeks are counted back from now in 7-day blocks, the same window "this week" uses: block 0 is this week, 1 the seven days before, and so on
      const k = Math.floor((now - (Date.parse(String(r.end).slice(0, 13).padEnd(13, '0') + ':00:00Z') || now)) / (7 * DAY)), pts = Array.isArray(r.meter) ? r.meter[1] - r.meter[0] : 0, a = acc[k] = acc[k] || { usd: 0, pts: 0, max: 0 };
      if (r.has_unpriced) a.has_unpriced = true;
      if (clean.some(o => inside(r, o))) continue;
      if (pts > 0 && r.usd_measured != null) { a.usd += r.usd_measured; a.pts += pts; } a.max = Math.max(a.max, r.usd_per_full_week); }
    const byWeek = {}; for (const k in acc) if (+k >= 1) byWeek[String(99 - k).padStart(2, '0')] = acc[k].pts >= 15 ? Math.round(acc[k].usd / (acc[k].pts / 100)) : acc[k].max;
    const past = Object.keys(byWeek).sort().slice(-5).map(k => byWeek[k]), pl = (report.pooled || {})[key], v = pl ? pl.usd_per_full_week : w.usd_per_full_week, resets = events.filter(e => e.provider === key && e.type === 'reset' && e.confidence === 'high').length, from = Math.round(w.meter_start_pct), to = Math.round(w.meter_end_pct), per = report.prices.plan_usd_per_week[key];
    const planUnpriced = !!(pl ? pl.has_unpriced : w.measured?.has_unpriced);
    const proof = key !== 'claude' || !measuredAt(now) || affects(key === 'google' ? 'antigravity' : key) || planUnpriced ? 'floor' : 'measured';
    const previous = previousValues.find(p => p.provider === key && p.plan === PLAN[key].plan && ['measured','floor'].includes(p.proof));
    let previousRoots = [];
    try { previousRoots = JSON.parse(previous?.source_roots || '[]'); } catch { previousRoots = []; }
    const rootComparison = rootsPresent || (Array.isArray(previousRoots) && previousRoots.length > 0);
    const baseline = previous && { ...previous, has_unpriced: previous.has_unpriced == null ? null : previous.has_unpriced === 1 };
    const reasons = comparisonReasons({ proof, has_unpriced: planUnpriced }, baseline, rootComparison, !!baseline && ledgerProofAt(w1).proof === 'floor');
    const change = reasons.length ? null : pctChange(v, baseline.usd_per_full_week);
    const retirementNote = allMachines && key === 'claude' ? retirementStatement(retired) : '';
    plans.push({ key, ...PLAN[key], usd_per_full_week: v, times_plan_price: Math.round(v / per), proof, has_unpriced: planUnpriced, ...(retirementNote ? { retirement_note: retirementNote } : {}), plan_usd_per_week: Math.round(per), meter_from: from, meter_to: to,
      meter: pl ? `${pl.stretches} stretches · ${pl.meter_points} points` : key === 'google' ? `no meter · cap after ${w.hours} h` : `meter ${from}% → ${to}% in ${w.hours} h`, priced_usd: pl ? pl.api_usd : w.measured.api_usd, fraction_of_week: pl ? +(pl.meter_points / 100).toFixed(2) : +((to - from) / 100).toFixed(2),
      other_machines_usd: pl && pl.other_machines_usd >= 1 ? Math.round(pl.other_machines_usd) : 0, usd_per_full_week_all_machines: pl && pl.other_machines_usd >= 1 ? pl.usd_per_full_week_all_machines : null,
      stretches: pl ? pl.stretches : 1, range_usd: report.this_week[key + '_range'] || null, resets_this_week: resets,
      tokens: pl ? `${ft(pl.output_tokens)} out ${ft(pl.cached_input_tokens)} cached` : `${ft(w.measured.output_tokens)} out ${ft(w.measured.cached_input_tokens)} cached`, models: models(w.measured.model_mix_by_usd, w.measured.has_unpriced), history: [...past, v], weeks: [...Object.keys(byWeek).sort().slice(-11).map(k => ({ weeks_ago: 99 - +k, to: new Date(now - (99 - +k) * 7 * DAY).toISOString().slice(0, 10), usd: byWeek[k], ...(rootsPresent || acc[99 - +k].has_unpriced ? { proof: 'floor' } : ledgerProofAt(now - (99 - +k) * 7 * DAY)) })), { weeks_ago: 0, to: new Date(now).toISOString().slice(0, 10), usd: v, proof }], change_vs_last_week_pct: change, not_compared: reasons });
  }

  // waste: account-weeks that closed in the last 7 days (and ones still open, shown as at risk, never as waste)
  const waste = []; let n = 0;
  for (const c of (report.codex_weeks || []).filter(c => c.quality !== 'too_small' && Date.parse(c.window_reset) > w1).sort((a, b) => a.window_reset < b.window_reset ? -1 : 1)) {
    const used = Math.round(c.meter_end_pct), limit = c.usd_per_full_week || (used > 0 ? c.measured.api_usd / (used / 100) : 0); if (!limit) continue;
    const open = c.status === 'open', left = Math.round(limit * (1 - used / 100)), hrs = Math.max(0, Math.round((Date.parse(c.window_reset) - now) / H));
    waste.push({ acct: c.account, account: 'ChatGPT Pro ' + String.fromCharCode(65 + n++), limit_usd: Math.round(limit), used_pct: used, unused_usd: open || c.capped ? 0 : left, at_risk_usd: open && !c.capped ? left : 0, open, why: c.capped ? 'hit the cap' : open ? `$${left} left, resets ${hrs} h` : 'you spent less' });
  }
  // an account-week priced far below the others was mostly used on machines that were not scanned: leave it out
  const med = waste.map(x => x.limit_usd).sort((a, b) => a - b)[Math.floor(waste.length / 2)] || 0, ok = waste.filter(x => x.limit_usd >= .25 * med);
  // several accounts on the same plan read as one line: the person thinks in plans, not in account letters
  const hidden = waste.length - ok.length;
  waste.length = 0;
  if (ok.length) { const L = ok.reduce((a, x) => a + x.limit_usd, 0), un = ok.reduce((a, x) => a + x.unused_usd, 0), risk = ok.reduce((a, x) => a + (x.at_risk_usd || 0), 0), nOpen = ok.filter(x => x.open).length, nClosed = ok.length - nOpen;
    const accounts = new Set(ok.map(x => x.acct).filter(Boolean)).size || 1, used = L ? Math.round(ok.reduce((a, x) => a + x.limit_usd * x.used_pct, 0) / L) : 0;
    const why = un && risk ? `$${risk.toLocaleString('en-US')} more still open` : un ? 'you spent less' : risk ? `$${risk} left, still open` : 'hit the cap';
    waste.push({ account: 'ChatGPT Pro 200' + (accounts > 1 ? ` (×${accounts})` : ''), accounts, account_weeks: ok.length, limit_usd: L, used_pct: used, unused_usd: un, at_risk_usd: risk, open: nOpen > 0, why }); }
  // Claude: each weekly window is judged on its own, from its stretches in start order (core sorts them). It proves the cap when
  // they read as one line that rises to 100%, with core's 4-point tolerance: two accounts can share a reset time, and the logs do
  // not name them. Google has no meter, and its quota error covers one model pool, not the plan: it gets no row (#154).
  const claude = plans.find(p => p.key === 'claude' && p.proof === 'measured');
  const windows = Object.values(Object.groupBy((report.claude_stints || []).filter(s => Date.parse(s.window_reset) > w1), s => s.window_reset));
  const running = ws => Date.parse(ws[0].window_reset) > now && ws.every(s => s.meter_end_pct < 100);
  const proven = ws => ws.at(-1).meter_end_pct >= 100 && ws.every((s, i) => !i || s.meter_start_pct >= ws[i - 1].meter_end_pct - 4);
  const spent = windows.filter(ws => !running(ws));
  if (claude && spent.length && spent.every(proven)) waste.unshift({ account: claude.plan, limit_usd: claude.usd_per_full_week, used_pct: 100, unused_usd: 0,
    ...(spent.length < windows.length ? { open: true, why: 'hit the cap, new week open' } : { why: 'hit the cap' }) });

  const unpricedModels = Object.create(null);
  for (const row of report.project_activity || []) {
    const time = Date.parse(row.hour + ':00:00Z');
    if (row.cost_complete !== false || time < w1 || time > now) continue;
    const model = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}(?:\[1[mM]\])?$/.test(row.model || '') ? row.model : 'unknown';
    unpricedModels[model] = (unpricedModels[model] || 0) + row.output;
  }
  const warnings = [...metadataWarnings];
  for (const e of scanErrors) warnings.push(`${e.machine}: ${e.error_count} scan error(s): ${errorDetail(e)}`);
  for (const c of cacheErrors) warnings.push(`${c.machine}: scan cache disabled (${c.error})`);
  if (Object.keys(unpricedModels).length) {
    const listStr = Object.entries(unpricedModels).map(([m, tok]) => `${m} (${tok} out)`).join(', ');
    warnings.push(`unpriced models excluded from API dollars: ${listStr}`);
    audit('note', `unpriced models excluded from API dollars: ${listStr}`);
  }
  // alex, omp and dsh get a row only when found; alex has no list price yet (#253), so its row is not priced
  const tools = ['claude', 'codex', 'antigravity', 'alex', 'omp', 'dsh'].filter(p => p === 'omp' || p === 'dsh' ? (report.other_tools || {})[p] : p !== 'alex' || (scanInfo.counts.alex || 0) > 0 || cur.some(a => a.provider === p) || (report.sessions_by_provider || {})[p]).map(p => { const r = cur.filter(a => a.provider === p), ot = (report.other_tools || {})[p];
    const sessions = (report.sessions_by_provider || {})[p] || 0, requests = sum(r, 'requests');
    const unpricedOut = sum(r, 'unpriced_output');
    return { tool: TOOL[p], key: p, found: ot ? true : (scanInfo.counts[p] || 0) > 0 || requests > 0 || sessions > 0, files: scanInfo.counts[p] || 0, source: ot ? 'usagemeter store' : 'session logs', priced: ot ? (ot.usd_fitted ? 'cost reported by omp; dsh priced at the rates those costs imply' : 'cost reported by the tool') : p === 'alex' ? 'not priced' : 'API list price', unpriced_output_tokens: unpricedOut, sessions, requests, output: sum(r, 'output'), cached: sum(r, 'cache_read'), fresh: sum(r, 'input_uncached'), usd: Math.round(sum(r, 'usd')) }; });
  const D = { source_roots: sourceRoots, generated_at: new Date(now).toISOString(), week: { from: new Date(w1).toISOString().slice(0, 10), to: new Date(now).toISOString().slice(0, 10) }, machines: 1 + (scanInfo.hosts || []).filter(x => x.ok).length, machines_missing: missing, machines_left_out: leftOut, machines_retained: scanInfo.retained || [], machines_retired: scanInfo.retired || [], retirement_conflicts: scanInfo.retirement_conflicts || [], scan_errors: scanErrors, unpriced_models_output_tokens: unpricedModels, warnings, days_scanned: cfg.days,
    plans, events, months: [], tools, waste, waste_hidden: hidden, totals: { output_tokens: sum(cur, 'output'), output_tokens_change_pct: usageCompared ? pctChange(sum(cur, 'output'), sum(prev, 'output')) : null, api_value_usd: Math.round(sum(cur, 'usd')), api_value_change_pct: pricedNow && pricedBefore ? pctChange(sum(cur, 'usd'), sum(prev, 'usd')) : null,
      tokens_per_day: perDay(act, 'output'), value_per_day: perDay(act, 'usd').map(Math.round) },
    heat: { days: names, rows: heat, note: pk[2] ? `peak ${names[pk[0]]} ${String(pk[1]).padStart(2, '0')}:00 · quiet ${names[quiet]}` : 'no activity' } };
  if (g) {
    const inw = (t, a, b) => t >= a && t < b, mc = g.prs.filter(t => inw(t, w1, now)).length, mp = g.prs.filter(t => inw(t, w0, w1)).length, per = Array(7).fill(0); for (const t of g.prs) { const i = di(t); if (i >= 0 && i < 7) per[i]++; }
    const cost = pricedNow && mc ? D.totals.api_value_usd / mc : null, costPrev = pricedBefore && mp ? sum(prev, 'usd') / mp : null;
    D.git = { merged_prs: mc, merged_prs_change_pct: g.coverage?.prs ? pctChange(mc, mp) : null, commits: g.commits.filter(t => t >= w1).length, repos: g.repos, usd_per_merged_pr: cost, usd_per_pr_change_pct: g.coverage?.prs && cost != null && costPrev ? pctChange(cost, costPrev) : null,
      prs_per_day: per, usd_per_pr_per_day: per.map((k, i) => !pricedNow ? null : k ? D.totals.value_per_day[i] / k : 0), sources: g.src, meter: g.meter, coverage: g.coverage };
  }

  const projectSettings = settings(HOME, { forScan: true }).projects || {};
  if (projectSettings.first_pass_exclude !== undefined && (!Array.isArray(projectSettings.first_pass_exclude) || projectSettings.first_pass_exclude.some(x => typeof x !== 'string' || /[#!]/.test(x) || projectFromKey(x) !== x))) throw new Error('projects.first_pass_exclude must be an array of canonical repository ids');
  D.projects = buildProjects(report.project_activity || [], g, allMachines, w1, now, { exclude: projectSettings.first_pass_exclude || [], scanStart: Date.parse(report.history_since) });
  // The one per-PR floor policy also excludes usage-only floors at either endpoint.
  const priorProjectUsage = (report.project_activity || []).filter(a => Date.parse(a.hour + ':00:00Z') < w1);
  if (D.git && (D.projects.floor || buildProjects(priorProjectUsage, null, true, w0, w1).floor)) D.git.usd_per_pr_change_pct = null;

  // player history: one small row per day, kept forever; XP, level, streak and bests are computed from it
  const hist = readHistory();
  const agg = {}; for (const a of act) { const k = dayKey(a.t), o = agg[k] = agg[k] || { out: 0, usd: 0, prs: 0, commits: 0 }; o.out += a.output || 0; o.usd += a.usd || 0; }
  if (g) { for (const t of g.prs) (agg[dayKey(t)] = agg[dayKey(t)] || { out: 0, usd: 0, prs: 0, commits: 0 }).prs++; for (const t of g.commits) (agg[dayKey(t)] = agg[dayKey(t)] || { out: 0, usd: 0, prs: 0, commits: 0 }).commits++; }
  // Tools prune their logs. Even a complete rescan cannot lower saved usage.
  // Git has its own 14-day window; usage coverage and machine selection do not govern delivery counts.
  const gitCovered = (k, metric) => !!g?.coverage?.[metric] && +new Date(k + 'T00:00:00') >= now - 14 * DAY;
  // A complete empty answer also replaces a saved delivery day with zero.
  for (const [k, old] of Object.entries(hist.days)) if (!agg[k]) agg[k] = { out: old.out || 0, usd: old.usd || 0, prs: 0, commits: 0 };
  const oldValue = (k, f) => (hist.days[k] || {})[f] || 0;
  // RFC 0009: which saved days were counted before a later fix, and which of them this run can recount.
  const toolOf = p => p === 'antigravity' ? 'google' : p, dp = {}, beforeFix = { day_provider: new Map(), day_model: new Map() };
  for (const a of act) { const k = dayKey(a.t) + '|' + toolOf(a.provider), o = dp[k] = dp[k] || { usd: 0, out: 0, req: 0, flag: 0, hours: 0 }; o.flag = a.has_unpriced == null || o.flag == null ? null : Math.max(o.flag, +a.has_unpriced); o.usd += a.usd || 0; o.out += a.output || 0; o.req += a.requests || 0; o.hours++; }
  const freshDays = { day_provider: new Map(Object.entries(dp).map(([k, o]) => { const [day, provider] = k.split('|'); return [k, { day, provider, api_usd: o.usd, output_tokens: o.out, requests: o.req, has_unpriced: o.flag, hours: o.hours }]; })),
    day_model: new Map((report.model_days || []).map(r => { const provider = toolOf(r.provider); return [[r.day, r.model, provider].join('|'), { day: r.day, model: r.model, provider, api_usd: r.usd, output_tokens: r.output, has_unpriced: r.has_unpriced == null ? null : +r.has_unpriced }]; })) };
  for (const b of report.before_fix || []) for (const [table, key] of [['day_provider', [dayKey(Date.parse(b.hour + ':00:00Z')), b.provider]], ['day_model', [b.hour.slice(0, 10), b.model, b.provider]]]) {
    const row = beforeFix[table].get(key.join('|')) || {}, x = row[b.issue] ||= { api_usd: 0, output_tokens: 0, requests: 0 }; x.api_usd += b.usd; x.output_tokens += b.output; x.requests += b.requests; beforeFix[table].set(key.join('|'), row); }
  let savedRows; try { savedRows = readSavedDays(HOME); } catch (e) { audit('note', e.message); throw e; }
  // A run that stopped between the database and history.json left the recounted history rows there.
  for (const [day, h] of Object.entries(savedRows.done.history || {})) if (hist.days[day]) Object.assign(hist.days[day], h);
  const evidence = scanInfo.recount, lostDays = new Set((evidence?.lost || []).map(u => u.day + '|' + toolOf(u.provider)));
  const everyLog = answered && !scanErrors.length && !!evidence?.since, wholeFrom = Date.parse((evidence?.since || '') + 'Z'), comparedFrom = Date.parse((evidence?.compared || '') + 'Z');
  // The history row of a recounted day follows the day's rows, so those rows must hold everything the history row does.
  const historyFits = day => { const h = hist.days[day], sum = f => savedRows.day_provider.reduce((s, r) => s + (r.day === day ? r[f] || 0 : 0), 0); return !h || (sum('output_tokens') + 9 >= (h.out || 0) && sum('api_usd') + 9 >= (h.usd || 0)); };
  const localDay = (day, provider) => { const start = +new Date(day + 'T00:00:00');
    if (!(start >= wholeFrom) || retired.some(r => !(Date.parse(r.last_scan_at) < start)) || lostDays.has(day + '|' + provider) || lostDays.has(day + '|alex') || !historyFits(day)) return false;
    return start >= comparedFrom ? 'compared' : 'alone'; };
  // a day_model row is on a UTC day: both local days it can touch must be whole
  const mayRecount = (table, day, provider) => { if (!everyLog) return false;
    const sure = (table === 'day_provider' ? [day] : [...new Set([dayKey(Date.parse(day + 'T00:00:00Z')), dayKey(Date.parse(day + 'T23:59:59Z'))])]).map(k => localDay(k, provider));
    return sure.includes(false) ? false : sure.includes('alone') ? 'alone' : 'compared'; };
  const recountPlan = planRecount(savedRows, freshDays, beforeFix, mayRecount);
  // Merged PRs come from no log: a saved day from before #176 is counted again from the stored rows (RFC 0009, #195).
  const byDayKey = times => { const by = {}; for (const t of times || []) by[dayKey(t)] = (by[dayKey(t)] || 0) + 1; return by; }, merged = byDayKey(g?.pr_days?.merged), twice = byDayKey(g?.pr_days?.twice);
  // a day only history.json holds, or holds higher, is a saved day too
  for (const [day, h] of Object.entries(hist.days)) { const row = savedRows.day.find(r => r.day === day); if (row) row.prs = Math.max(row.prs || 0, h.prs || 0); else if (h.prs) savedRows.day.push({ day, prs: h.prs, commits: h.commits || 0, rules_version: null }); }
  const savedPrs = new Set(savedRows.day.filter(r => r.prs).map(r => r.day));
  const prPlan = planPrRecount(savedRows, day => gitCovered(day, 'prs') ? { now: agg[day]?.prs || 0, then: Infinity } : g?.coverage?.prs && +new Date(day + 'T00:00:00') >= g.pr_days?.from && +new Date(day + 'T24:00:00') <= g.pr_days.to ? { now: merged[day] || 0, then: (merged[day] || 0) + (twice[day] || 0) } : null);
  recountPlan.replaced.day = prPlan.replaced; recountPlan.older.day = prPlan.older; recountPlan.same = prPlan.same;
  // after `worthit days restore` an older count stays as it was put back
  const prsCovered = k => gitCovered(k, 'prs') && !prPlan.older.some(r => r.day === k);
  const recounted = recordRecount(savedRows.done, recountPlan, now);
  if (copySavedDays(HOME, savedRows, hist, recountPlan)) audit('write', tilde(path.join(HOME, 'days-before-recount.json')) + '  (saved days as they were before the recount; worthit days restore puts them back)');
  D.saved_days = savedDaysReport(recountPlan, recounted, savedRows.recount);
  const recountedHistory = {}; for (const day of new Set([...recountPlan.replaced.day_provider.values()].map(x => x.before.day))) {
    const final = new Map(savedRows.day_provider.filter(r => r.day === day).map(r => [r.provider, r]));
    for (const r of freshDays.day_provider.values()) if (r.day === day) { const s = final.get(r.provider); final.set(r.provider, s ? { api_usd: Math.max(s.api_usd || 0, r.api_usd), output_tokens: Math.max(s.output_tokens || 0, r.output_tokens) } : r); }
    for (const { before: b, after } of recountPlan.replaced.day_provider.values()) if (b.day === day) { if (after) final.set(b.provider, after); else final.delete(b.provider); }
    recountedHistory[day] = { out: Math.round([...final.values()].reduce((s, r) => s + (r.output_tokens || 0), 0)), usd: Math.round([...final.values()].reduce((s, r) => s + (r.api_usd || 0), 0)) };
  }
  for (const { before, after } of prPlan.replaced.values()) (recountedHistory[before.day] ||= {}).prs = after.prs;
  const olderUsd = olderDays(recountPlan.older.day_provider, 'usd');
  for (const [k, o] of Object.entries(agg)) hist.days[k] = { out: Math.max(Math.round(o.out), oldValue(k, 'out')), usd: Math.max(Math.round(o.usd), oldValue(k, 'usd')), prs: Math.max(o.prs, prsCovered(k) && !prPlan.replaced.has(k) ? 0 : oldValue(k, 'prs')), commits: Math.max(o.commits, gitCovered(k, 'commits') ? 0 : oldValue(k, 'commits')) };
  fs.mkdirSync(HOME, { recursive: true }); writeFileAtomic(historyFile, JSON.stringify(hist)); for (const [day, h] of Object.entries(recountedHistory)) if (hist.days[day]) Object.assign(hist.days[day], h);      // on disk only once the database holds the recount
  audit('write', tilde(historyFile) + `  (${Object.keys(hist.days).length} daily rows)`);
  // delivery: what the merged pull requests were (title prefix), ranked, and how features and their cost moved day by day, week by week, month by month
  if (g && g.kinds && g.kinds.length) {
    const K = g.kinds, count = rs => { const c = { prs: rs.length }; for (const [, k] of rs) c[k] = (c[k] || 0) + 1; return c; }, between = (a, b) => K.filter(([t]) => t >= a && t < b);
    const cur7 = count(between(w1, now + 1)), prev7 = count(between(w0, w1)), each = (usd, c, min = 5) => usd != null && (c.feat || 0) >= min ? Math.round(usd / c.feat) : null, share = c => c.prs ? Math.round(100 * (c.fix || 0) / c.prs) : null;
    // a day with an older count has no cost to show: it would be compared with days counted by the current rules
    const dayUsd = k => { const r = hist.days[k]; return r && r.usd && !olderUsd.has(k) ? r.usd : null; }, byDay = {}, byMonth = {}; for (const [t, k] of K) { const dk = dayKey(t); (byDay[dk] = byDay[dk] || []).push([t, k]); (byMonth[dk.slice(0, 7)] = byMonth[dk.slice(0, 7)] || []).push([t, k]); }
    const shape = (c, usd, min) => ({ prs: c.prs, features: c.feat || 0, fixes: c.fix || 0, fix_share_pct: share(c), usd: usd == null ? null : Math.round(usd), usd_per_feature: each(usd, c, min) });
    const weeks = []; for (let a = 11; a >= 0; a--) { const end = now - a * 7 * DAY, c = count(between(end - 7 * DAY, end + (a ? 0 : 1))); if (!c.prs) continue;
      let usd = a === 0 ? D.totals.api_value_usd : a === 1 ? sum(prev, 'usd') : 0, n = a < 2 ? 7 : 0; if (a >= 2) for (let i = 0; i < 7; i++) { const k = dayKey(end - i * DAY), v = dayUsd(k); if (v != null) { usd += v; n++; } else if (olderUsd.has(k)) n = -99; }
      weeks.push({ weeks_ago: a, to: new Date(end).toISOString().slice(0, 10), ...shape(c, pricedAt(end) && n >= 5 ? usd : null) }); }       // a floor or a week with fewer than 5 priced days has no trustworthy cost
    // Saved daily/monthly usage has no period proof. Withhold these cost series
    // when either source week is incomplete; keep independent delivery counts.
    const days = []; for (let i = 13; i >= 0; i--) { const dk = dayKey(now - i * DAY); days.push({ day: dk, ...shape(count(byDay[dk] || []), pricedNow && pricedBefore ? dayUsd(dk) : null, 3) }); }
    const months = Object.keys(byMonth).sort().map(mo => { let usd = 0, n = 0, older = false; for (const [dk, r] of Object.entries(hist.days)) if (dk.startsWith(mo) && r.usd) { usd += r.usd; n++; if (olderUsd.has(dk)) older = true; }
      return { month: mo, days_with_cost: n, ...shape(count(byMonth[mo]), pricedNow && pricedBefore && n && !older ? usd : null) }; });
    const f0 = each(pricedNow ? D.totals.api_value_usd : null, cur7), f1 = each(pricedBefore ? sum(prev, 'usd') : null, prev7);
    D.delivery = { source: 'title prefix of each merged pull request (feat:, fix:, docs: ...); a cost per feature needs 5 features in the week (3 in a day)', typed_pct: cur7.prs ? Math.round(100 * (cur7.prs - (cur7.other || 0)) / cur7.prs) : null,
      kinds: Object.keys(KINDS).filter(k => cur7[k] || prev7[k]).map(k => ({ kind: k, label: KINDS[k], prs: cur7[k] || 0, share_pct: cur7.prs ? Math.round(100 * (cur7[k] || 0) / cur7.prs) : 0, last_week: prev7[k] || 0, change_pct: g.coverage?.prs ? pctChange(cur7[k] || 0, prev7[k] || 0) : null })).sort((x, y) => y.prs - x.prs),
      features: cur7.feat || 0, features_change_pct: g.coverage?.prs ? pctChange(cur7.feat || 0, prev7.feat || 0) : null, usd_per_feature: f0, usd_per_feature_change_pct: g.coverage?.prs && f0 != null && f1 ? pctChange(f0, f1) : null,
      fix_share_pct: share(cur7), fix_share_last_week_pct: share(prev7), days, weeks, months };
  }

  // the player's own store, ~/.worthit/worthit.db (SQLite): small daily rows per provider, each run's measured plan value, months on top
  let months = [], db;
  try {
    const dbf = path.join(HOME, 'worthit.db');
    db = openStore(dbf);
    db.exec('BEGIN IMMEDIATE');
    const version = storeSchemaVersion(db);
    if (version > 1) {
      const notice = `newer store schema (version ${version}, supported 1)`;
      warnings.push(notice);
      console.error('worthit: ' + notice);
    }
    if (version <= 1) {
      db.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS day_model (day TEXT, model TEXT, provider TEXT, output_tokens INTEGER, api_usd REAL, PRIMARY KEY (day,model,provider));
      CREATE TABLE IF NOT EXISTS day_provider (day TEXT, provider TEXT, api_usd REAL, output_tokens INTEGER, requests INTEGER, PRIMARY KEY (day, provider));
      CREATE TABLE IF NOT EXISTS day (day TEXT PRIMARY KEY, prs INTEGER, commits INTEGER);
      CREATE TABLE IF NOT EXISTS plan_value (day TEXT, provider TEXT, plan TEXT, usd_per_full_week INTEGER, times_plan_price INTEGER, stretches INTEGER, proof TEXT, PRIMARY KEY (day, provider));`);
      for (const table of ['day_provider', 'day_model', 'plan_value']) {
        const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
        if (!columns.includes('has_unpriced')) db.exec(`ALTER TABLE ${table} ADD COLUMN has_unpriced INTEGER`);
        if (table === 'plan_value' && !columns.includes('source_roots')) db.exec('ALTER TABLE plan_value ADD COLUMN source_roots TEXT');
      }
      db.exec(`DROP VIEW IF EXISTS month;
        CREATE VIEW month AS SELECT substr(day,1,7) AS month, provider, ROUND(SUM(api_usd)) AS api_usd,
          SUM(output_tokens) AS output_tokens, SUM(requests) AS requests, COUNT(DISTINCT day) AS days,
          MAX(has_unpriced) AS has_unpriced FROM day_provider GROUP BY 1,2;
        INSERT INTO day_model (day,model,provider,output_tokens,api_usd,has_unpriced)
          SELECT day,model,'google',output_tokens,api_usd,has_unpriced FROM day_model WHERE provider='antigravity'
          ON CONFLICT(day,model,provider) DO UPDATE SET output_tokens=MAX(output_tokens,excluded.output_tokens),
            api_usd=MAX(api_usd,excluded.api_usd), has_unpriced=MAX(has_unpriced,excluded.has_unpriced);
        DELETE FROM day_model WHERE provider='antigravity';`);
      if (version < 1) db.exec("INSERT OR REPLACE INTO meta (k,v) VALUES ('store_schema_version','1')");
    }
    ensureRulesColumn(db);
    applyRecount(db, recountPlan, recounted, recountedHistory);
    // Stored usage keeps per-field maxima outside a recount; Git has independent coverage. A new row gets this run's rules version, a saved one keeps its own.
    const upP = db.prepare(`INSERT INTO day_provider (day, provider, api_usd, output_tokens, requests, has_unpriced, rules_version) VALUES (?, ?, ?, ?, ?, ?, ${RULES_VERSION}) ON CONFLICT (day, provider) DO UPDATE SET has_unpriced = MAX(has_unpriced, excluded.has_unpriced), api_usd = MAX(api_usd, excluded.api_usd), output_tokens = MAX(output_tokens, excluded.output_tokens), requests = MAX(requests, excluded.requests)`);
    const putDay = db.prepare(`INSERT INTO day (day, prs, commits, rules_version) VALUES (?, ?, ?, ?) ON CONFLICT (day) DO UPDATE SET prs = CASE WHEN ? THEN excluded.prs ELSE MAX(prs, excluded.prs) END, commits = CASE WHEN ? THEN excluded.commits ELSE MAX(commits, excluded.commits) END,
      rules_version = CASE WHEN ? OR COALESCE(prs, 0) = 0 THEN excluded.rules_version ELSE rules_version END`), upD = (day, prs, commits, prsWhole, commitsWhole, rules) => putDay.run(day, prs, commits, rules, prsWhole, commitsWhole, prsWhole);
    // a count that is new, or was counted again, is by today's rules
    const prRules = k => prsCovered(k) || !savedPrs.has(k) || prPlan.replaced.has(k) || prPlan.same.includes(k) ? RULES_VERSION : null;
    const upV = db.prepare('INSERT OR REPLACE INTO plan_value (day, provider, plan, usd_per_full_week, times_plan_price, stretches, proof, source_roots, has_unpriced) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const [k, o] of Object.entries(dp)) { const [day, provider] = k.split('|'); upP.run(day, provider, +o.usd.toFixed(2), Math.round(o.out), o.req, o.flag); }
    for (const [k, o] of Object.entries(hist.days)) upD(k, o.prs || 0, o.commits || 0, +prsCovered(k), +gitCovered(k, 'commits'), prRules(k));
    if (g?.coverage?.prs) {
      // A legacy SQLite-only day can have a saved count even when this recount found no PRs for it.
      const savedDays = db.prepare('SELECT day, commits FROM day WHERE day BETWEEN ? AND ? AND prs <> 0').all(dayKey(w0), dayKey(now));
      for (const { day, commits } of savedDays) {
        if (!Object.hasOwn(hist.days, day) && prsCovered(day)) upD(day, 0, commits, 1, 0, RULES_VERSION);
      }
    }
    for (const p of plans) upV.run(dayKey(now), p.key, p.plan, p.usd_per_full_week, p.times_plan_price, p.stretches || 1, p.proof, JSON.stringify(sourceRoots), +p.has_unpriced);
    const upM = db.prepare(`INSERT INTO day_model (day,model,provider,output_tokens,api_usd,has_unpriced,rules_version) VALUES (?,?,?,?,?,?,${RULES_VERSION})
      ON CONFLICT(day,model,provider) DO UPDATE SET output_tokens=MAX(output_tokens,excluded.output_tokens),
        api_usd=MAX(api_usd,excluded.api_usd), has_unpriced=MAX(has_unpriced,excluded.has_unpriced)`);
    for (const r of report.model_days || []) upM.run(r.day, r.model, r.provider === 'antigravity' ? 'google' : r.provider,
      r.output, r.usd, r.has_unpriced == null ? null : +r.has_unpriced);
    db.exec('COMMIT');
    if (Object.keys({ ...recountedHistory, ...savedRows.done.history }).length) { writeFileAtomic(historyFile, JSON.stringify(hist)); historyFollowed(db); }
    const lim = {}; for (const r of db.prepare("SELECT substr(day, 1, 7) AS month, provider, ROUND(AVG(usd_per_full_week)) AS v, COUNT(*) AS n FROM plan_value WHERE proof = 'measured' AND has_unpriced = 0 GROUP BY 1, 2").all()) lim[r.month + '|' + r.provider] = r;
    const prd = {}; for (const r of db.prepare('SELECT substr(day, 1, 7) AS month, SUM(prs) AS prs, SUM(commits) AS commits FROM day GROUP BY 1').all()) prd[r.month] = r;
    months = db.prepare('SELECT * FROM month ORDER BY month DESC, api_usd DESC').all().filter(r => PLAN[r.provider]).map(r => { const perMonth = report.prices.plan_usd_per_week[r.provider] * 52 / 12, l = lim[r.month + '|' + r.provider];
      return { month: r.month, key: r.provider, plan: PLAN[r.provider].plan, color: PLAN[r.provider].color, days_tracked: r.days, has_unpriced: r.has_unpriced, older_count_days: new Set(recountPlan.older.day_provider.filter(x => x.provider === r.provider && x.day.startsWith(r.month)).map(x => x.day)).size, api_usd_used: r.api_usd, output_tokens: r.output_tokens, plan_usd_per_month: Math.round(perMonth), used_times_plan_price: +(r.api_usd / perMonth).toFixed(1),
        weekly_limit_usd: l ? l.v : null, weekly_limit_readings: l ? l.n : 0, merged_prs: (prd[r.month] || {}).prs || 0, older_pr_count_days: prPlan.older.filter(x => x.day.startsWith(r.month)).length, commits: (prd[r.month] || {}).commits || 0 }; });

    // model mix: per day and model in the store, shown as rolling 7-day blocks ending today (UTC days)
    const NW = 8, tdy = Date.parse(new Date(now).toISOString().slice(0, 10) + 'T00:00:00Z'), blk = {}, seenDays = {};
    const prov = {}, unpriced = Array.from({ length: NW }, () => new Set()), olderShare = new Set();
    for (const x of recountPlan.older.day_model) { const wk = Math.floor((tdy - Date.parse(x.day + 'T00:00:00Z')) / DAY / 7); if (wk < 0 || wk >= NW) continue; unpriced[wk].add(mixName(x.model)); if (x.rules.some(r => r.affects.includes('output'))) olderShare.add(wk); }
    for (const r of db.prepare('SELECT day, model, provider, output_tokens AS o, api_usd AS u, has_unpriced FROM day_model WHERE day >= ?').all(new Date(tdy - (NW * 7 - 1) * DAY).toISOString().slice(0, 10))) {
      const wk = Math.floor((tdy - Date.parse(r.day + 'T00:00:00Z')) / DAY / 7); if (wk < 0 || wk >= NW) continue;
      const name = mixName(r.model);
      if (r.has_unpriced === 1) unpriced[wk].add(name);
      if (!r.o) continue;
      (seenDays[wk] = seenDays[wk] || new Set()).add(r.day); const b = blk[wk] = blk[wk] || {}, x = b[name] = b[name] || { o: 0, u: 0 }; x.o += r.o; x.u += r.u; prov[name] = prov[name] || {}; prov[name][r.provider] = (prov[name][r.provider] || 0) + r.o; }
    const ws = Object.keys(blk).map(Number).filter(k => k === 0 || seenDays[k].size >= 5).sort((a, b) => b - a);       // oldest first; a block with under 5 days of data is left out
    if (ws.length) {
      const tot = k => Object.values(blk[k]).reduce((s, x) => s + x.o, 0), all = {}; for (const k of ws) for (const [n, x] of Object.entries(blk[k])) all[n] = (all[n] || 0) + x.o / tot(k);
      const lastK = ws[ws.length - 1], shareIn = (k, n) => ((blk[k][n] || {}).o || 0) / tot(k), peak = n => Math.max(...ws.map(k => shareIn(k, n))), pct = v => +(100 * v).toFixed(1), last = ws.length - 1;
      // a row for every model that reached 5% of some week (max 9), biggest this week first
      const top = Object.keys(all).filter(n => peak(n) >= 0.05).sort((a, b) => (shareIn(lastK, b) - shareIn(lastK, a)) || (peak(b) - peak(a))).slice(0, 9);
      const mk = (label, pick, open) => { const share = ws.map(k => pct(Object.entries(blk[k]).filter(([n]) => pick(n)).reduce((s, [, x]) => s + x.o, 0) / tot(k)));
        const cur = Object.entries(blk[ws[last]]).filter(([n]) => pick(n)).reduce((s, [, x]) => ({ o: s.o + x.o, u: s.u + x.u }), { o: 0, u: 0 });
        const rate = cur.o && ![...unpriced[lastK]].some(pick) ? +(cur.u / (cur.o / 1e6)).toFixed(2) : null;
        return { model: label, open, share_pct: share, change_pts: last && !olderShare.has(ws[last]) && !olderShare.has(ws[last - 1]) ? +(share[last] - share[last - 1]).toFixed(1) : null, output_tokens: cur.o, api_usd: Math.round(cur.u), usd_per_m_output: rate }; };
      const series = top.map(n => ({ ...mk(n, x => x === n, isUnrecordedModel(n) ? null : isOpenModel(n)), tool: Object.entries(prov[n] || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || null }));
      const rest = Object.keys(all).filter(n => !top.includes(n)); if (rest.length) series.push({ ...mk(`${rest.length} smaller`, x => !top.includes(x), null), tool: null, models: rest.sort((a, b) => peak(b) - peak(a)).slice(0, 12) });
      D.model_mix = { weeks: ws.map(k => new Date(tdy - (k * 7 + 6) * DAY).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })), metric: 'share of output tokens per 7 days', series,
        open: mk('open-weight models', isOpenModel, true), closed: mk('closed models', isClosedModel, false), open_rule: 'open = DeepSeek, GLM, Kimi (k-series), Qwen, Llama, Mistral, Gemma, MiniMax and every alex model; everything else with a recorded model counts as closed; unknown (model not recorded) is neither, so open + closed + unknown = 100%' };
    }
    audit('write', tilde(dbf) + `  (SQLite: ${Object.keys(dp).length} day rows updated, ${months.length} month rows)`);
  } catch (e) {
    audit('note', 'worthit.db write failed: ' + e.message);
    throw new Error('cannot update worthit.db: ' + e.message);
  } finally {
    if (db?.isOpen) db.close();
  }
  D.months = months;
  D.warnings.push(...savedDayNotes(D, now));
  if (rootsPresent && D.model_mix) {
    for (const row of [...D.model_mix.series, D.model_mix.open, D.model_mix.closed]) row.change_pts = null;
  }
  const keys = Object.keys(hist.days).sort(), xp = keys.reduce((s, k) => s + Math.round(hist.days[k].out / 1e5) + 25 * hist.days[k].prs + 2 * hist.days[k].commits, 0), level = Math.floor(Math.sqrt(xp / 2500)) + 1;
  let streak = 0; for (let t = d0.getTime(); (hist.days[dayKey(t)] || {}).out > 0; t -= DAY) streak++;
  const old = keys.filter(k => k < dayKey(days[0])).reverse(), blocks = []; for (let i = 0; i + 7 <= old.length; i += 7) { const span = old.slice(i, i + 7), b = span.map(k => hist.days[k]); blocks.push({ older: span.some(k => olderUsd.has(k)), out: b.reduce((s, x) => s + x.out, 0), prs: b.reduce((s, x) => s + x.prs, 0), usd: b.reduce((s, x) => s + x.usd, 0) }); }
  // An older count can only be too high. This week beating one is still true for tokens, but no week is the cheapest while an earlier one may have cost less.
  const olderOut = olderDays(recountPlan.older.day_provider, 'output'), weekHas = set => days.some(t => set.has(dayKey(t)));
  const bests = []; if (!rootsPresent && blocks.length) { if (!weekHas(olderOut) && D.totals.output_tokens > Math.max(...blocks.map(b => b.out))) bests.push('most tokens in a week');
    if (D.git?.coverage?.prs && D.git.merged_prs > Math.max(...blocks.map(b => b.prs))) bests.push('PRs merged in a week');
    const priced = blocks.filter(b => b.prs), pc = priced.map(b => b.usd / b.prs); if (!weekHas(olderUsd) && !priced.some(b => b.older) && D.git?.coverage?.prs && D.git.usd_per_merged_pr != null && pc.length && D.git.usd_per_merged_pr < Math.min(...pc)) bests.push('lowest cost per PR'); }
  D.game = { level, title: TITLES[Math.min(level - 1, TITLES.length - 1)], xp, xp_next: 2500 * level * level, streak_days: streak, days_tracked: keys.length, personal_bests: bests };
  const lastFile = path.join(HOME, 'last.json');
  try {
    writeFileAtomic(lastFile, JSON.stringify(D));
    audit('write', tilde(lastFile));
  } catch (e) {
    audit('note', 'last.json write failed: ' + e.message);
    throw new Error('cannot update last.json: ' + e.message);
  }
  return D;
}
