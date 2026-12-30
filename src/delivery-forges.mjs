// RFC 0004 / 0010: within the 1,200-request budget, reuse proved merged evidence from
// worthit.db. A changed or undiscovered merge time needs an item request to confirm identity.
import { openEvidenceCache, PR_HISTORY_MS, SHA } from './pr-evidence.mjs';
import { projectFromKey } from './projects.mjs';

export function deliveryIdentity(key) {
  const project = projectFromKey(key), match = /([#!])(\d+)$/.exec(key);
  if (!project || !match) return null;
  const host = project.split('/')[0], repo = project.slice(host.length + 1);
  const forge = host === 'github.com' && match[1] === '#' ? 'github' : match[1] === '!' ? 'gitlab' : 'unsupported';
  return { project, host, repo, forge, number: +match[2], mark: match[1] };
}

export function supersedes(title, id) {
  const text = String(title || '').trim(), m = /^Supersedes ([#!])(\d+)$/i.exec(text);
  if (m) return m[1] === id.mark ? { key: `${id.project}${m[1]}${+m[2]}` } : { reason: 'wrong_reference_type' };
  return /^Supersedes\b/i.test(text) ? { reason: 'invalid_supersede_reference' } : null;
}

export async function collectDeliveryEvidence(physical, { run, audit, start, end, enabled = true, maxRequests, maxPages = 30, storeFile, onCounts } = {}) {
  if (!enabled) return null;
  const inWindow = [], outside = [];
  for (const pr of physical) {
    if (pr.merged_ms >= start && pr.merged_ms < end) inWindow.push(pr);
    else outside.push(pr);
  }
  const newestFirst = (a, b) => b.merged_ms - a.merged_ms;
  const ordered = [...inWindow.sort(newestFirst), ...outside.sort(newestFirst)];
  const limit = maxRequests ?? 1200;
  let used = 0;
  const records = new Map(), cache = new Map();
  const request = async (id, endpoint) => {
    const key = `${id.host}/${endpoint}`;
    if (cache.has(key)) return cache.get(key);
    if (used >= limit) throw new Error('request_budget');
    used++;
    const pending = (async () => {
      const cli = id.forge === 'github' ? 'gh' : 'glab';
      const args = cli === 'gh' ? ['api', endpoint] : ['api', '--hostname', id.host, endpoint];
      audit('net', `${cli} ${args.join(' ')}  (delivery metadata)`);
      const result = await run(cli, args, 30000);
      if (result.code !== 0) throw new Error('request_failed');
      try { return JSON.parse(result.out); } catch { throw new Error('invalid_response'); }
    })();
    cache.set(key, pending); return pending;
  };
  const pages = async (id, endpoint, limit = Infinity) => {
    const all = [];
    for (let page = 1; page <= maxPages; page++) {
      const list = await request(id, `${endpoint}${endpoint.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      if (!Array.isArray(list)) throw new Error('invalid_page');
      all.push(...list);
      if (all.length >= limit) throw new Error('api_cap');
      // Ask for an empty terminator too: malformed/truncated intermediate pages fail closed.
        if (!list.length) return all;
    }
    throw new Error('page_budget');
  };
  const newRecord = (key, merged_ms) => ({ key, ...deliveryIdentity(key), merged_ms, title: '', branch: null, commits: [], lineage: [],
    base_ancestors: [], completeness: { metadata: false, commits: false, parents: false, diffs: false }, reasons: [] });
  const itemPathFor = r => r.forge === 'github' ? `repos/${r.repo}/pulls/${r.number}` : `projects/${encodeURIComponent(r.repo)}/merge_requests/${r.number}`;
  const deferredCommitLists = [];
  const readItem = async r => {
    if (!r.forge || r.forge === 'unsupported') { r.reasons.push('unsupported_forge'); return; }
    const gh = r.forge === 'github', prefix = gh ? `repos/${r.repo}` : `projects/${encodeURIComponent(r.repo)}`;
    const itemPath = itemPathFor(r);
    const commitPath = sha => `${prefix}/${gh ? 'commits' : 'repository/commits'}/${sha}`;
    const metadata = async sha => {
      if (!SHA.test(sha || '')) throw new Error('missing_sha');
      const c = await request(r, commitPath(sha));
      const parents = gh ? c.parents?.map(p => p.sha) : c.parent_ids;
      if (!Array.isArray(parents) || parents.some(p => !SHA.test(p))) throw new Error('missing_parents');
      if ((gh ? c.sha : c.id) !== sha) throw new Error('commit_identity');
      return { raw: c, sha, parents, committed_at: gh ? c.commit?.committer?.date : c.committed_date };
    };
    const tree = async sha => {
      // A tree inventory proves file names even when GitLab's /diff silently reaches its file cap.
      const list = await pages(r, `${prefix}/repository/tree?ref=${sha}&recursive=true`);
      const map = new Map();
      for (const f of list) {
        if (!f.path || !f.type || !f.id || !f.mode || map.has(f.path)) throw new Error('incomplete_tree');
        if (f.type !== 'tree') map.set(f.path, `${f.type}:${f.id}:${f.mode}`);
      }
      return map;
    };
    const changedFiles = async c => {
      if (gh) {
        const files = [], first = c.raw;
        if (!Array.isArray(first.files)) throw new Error('missing_files');
        for (let page = 1; page <= maxPages; page++) {
          const v = page === 1 ? await request(r, `${commitPath(c.sha)}?per_page=100&page=1`) : await request(r, `${commitPath(c.sha)}?per_page=100&page=${page}`);
          if (!Array.isArray(v.files)) throw new Error('missing_files');
          files.push(...v.files);
          if (files.length >= 3000) throw new Error('github_files_cap');
          if (!v.files.length) {
            if (new Set(files.map(f => f.filename)).size !== files.length) throw new Error('duplicate_file_page');
            return files.map(f => {
            if (!f.filename || !f.status || f.status === 'renamed' && !f.previous_filename) throw new Error('missing_file_path');
            return { path: f.filename, old_path: f.previous_filename || f.filename };
            });
          }
        }
        throw new Error('page_budget');
      }
      const before = await tree(c.parents[0]), after = await tree(c.sha);
      return [...new Set([...before.keys(), ...after.keys()])].filter(p => before.get(p) !== after.get(p)).map(p => ({ path: p, old_path: p }));
    };
    let item;
    let readingMerge = false;
    const readCommitList = async () => {
      try {
        const list = await pages(r, `${itemPath}/commits`, gh ? 250 : Infinity);
        r.commits = list.map(c => ({ sha: gh ? c.sha : c.id }));
        if (r.commits.some(c => !SHA.test(c.sha || '')) || new Set(r.commits.map(c => c.sha)).size !== r.commits.length || !r.commits.some(c => c.sha === r.head_sha)) throw new Error('incomplete_commits');
        if (gh && (!Number.isInteger(item.commits) || item.commits !== list.length)) throw new Error('incomplete_commits');
        r.completeness.commits = true;
      } catch (e) { const why = e.message === 'api_cap' ? 'github_commits_cap' : e.message; if (!r.reasons.includes(why)) r.reasons.push(why); }
    };
    try {
      item = await request(r, itemPath);
      if (+item[gh ? 'number' : 'iid'] !== r.number || !item.created_at || !item.title || !item[gh ? 'head' : 'diff_refs']) throw new Error('missing_metadata');
      r.title = item.title; r.opened_at = item.created_at;
      r.merge_commit_sha = item.merge_commit_sha;
      r.fetched_at = new Date().toISOString();
      if (item.merged_at) { r.merged_at = item.merged_at; r.merged_ms = Date.parse(item.merged_at); }
      r.branch = gh ? item.head?.ref : item.source_branch;
      r.head_sha = gh ? item.head?.sha : item.diff_refs?.head_sha;
      r.completeness.metadata = !!r.branch && SHA.test(r.head_sha || '') && Number.isFinite(Date.parse(r.opened_at));
      // Cross-repository source branches are ambiguous against local canonical origin ids.
      const source = gh ? item.head?.repo?.full_name : item.source_project_id;
      r.same_repository = gh ? typeof source === 'string' && source.toLowerCase() === r.repo : source != null && source === item.target_project_id;
      r.supersedes = supersedes(r.title, r);
      readingMerge = true;
      // A normal GitHub merge proves its pre-merge target by the merge's first parent.
      // A squash/rebase does not retain those roles and cannot establish first-pass truth.
      if (gh) {
        const merge = await metadata(item.merge_commit_sha);
        if (merge.parents.length !== 2 || merge.parents[1] !== r.head_sha) throw new Error('rewritten_or_unproven_merge');
        r.base_before_sha = merge.parents[0];
      } else {
        // start_sha is target HEAD when the historical MR diff version was created.
        r.base_before_sha = item.diff_refs?.start_sha;
        const merge = await metadata(item.merge_commit_sha);
        if (merge.parents.length !== 2 || merge.parents[1] !== r.head_sha || !SHA.test(r.base_before_sha || '')) throw new Error('rewritten_or_unproven_merge');
        r.base_before_sha = merge.parents[0];
      }
      readingMerge = false;
      await readCommitList();
      const isBase = async sha => {
        if (sha === r.base_before_sha) return true;
        const v = await request(r, gh ? `${prefix}/compare/${sha}...${r.base_before_sha}?per_page=1` : `${prefix}/repository/compare?from=${sha}&to=${r.base_before_sha}&straight=true`);
        if (v.compare_timeout || v.overflow) throw new Error('incomplete_compare');
        if (gh) {
          if (!['ahead', 'identical', 'behind', 'diverged'].includes(v.status)) throw new Error('missing_ancestry');
          return v.status === 'ahead' || v.status === 'identical';
        }
        // Compare merge-base is not exposed consistently by older GitLab hosts. Walk the
        // historical target graph instead, with a hard bound, to prove exact membership.
        const seen = new Set(), pending = [r.base_before_sha];
        while (pending.length) {
          const at = pending.pop(); if (at === sha) return true;
          if (seen.has(at)) continue; seen.add(at);
          if (seen.size > 250) throw new Error('ancestry_budget');
          pending.push(...(await metadata(at)).parents);
        }
        return false;
      };
      const seen = new Set(); let at = r.head_sha;
      while (true) {
        if (seen.has(at) || seen.size >= 250) throw new Error('lineage_budget');
        seen.add(at);
        if (await isBase(at)) { r.base_ancestors.push(at); break; }
        const c = await metadata(at);
        if (!c.parents.length || c.parents.length > 2) throw new Error('unproven_parent_roles');
        if (!Number.isFinite(Date.parse(c.committed_at))) throw new Error('missing_timestamp');
        if (c.parents.length === 2) {
          if (!await isBase(c.parents[1])) throw new Error('non_base_merge');
          if (await isBase(c.parents[0])) throw new Error('unproven_parent_roles');
          r.base_ancestors.push(c.parents[1]);
          c.base_integration = true; c.files = []; c.files_complete = true;
        } else {
          c.files = await changedFiles(c); c.files_complete = true;
        }
        r.lineage.push({ sha: c.sha, parents: c.parents, committed_at: c.committed_at, base_integration: !!c.base_integration, files: c.files, files_complete: c.files_complete });
        at = c.parents[0];
      }
      r.completeness.parents = true; r.completeness.diffs = true;
    } catch (e) {
      r.reasons.push(e.message);
      if (readingMerge && e.message !== 'request_budget') deferredCommitLists.push(readCommitList);
    }
    r.reasons = [...new Set(r.reasons)];
  };
  const mergeTimes = new Map(ordered.map(p => [p.key, p.merged_ms]));
  const budgetStops = new Set();
  const evidence = openEvidenceCache(storeFile, audit);
  const fresh = [];
  let hits = 0, revalidated = 0, notRead = 0, fromNetwork = 0;
  const readRecord = async key => {
    const record = newRecord(key, mergeTimes.get(key) ?? null);
    const cached = evidence?.get(record);
    if (cached) {
      if (cached.merged_ms === mergeTimes.get(key)) { hits++; return cached; }
      try {
        const item = await request(record, itemPathFor(record)), gh = record.forge === 'github';
        if (Number(gh ? item.number : item.iid) === record.number &&
            (gh ? item.head?.sha : item.diff_refs?.head_sha) === cached.head_sha &&
            item.merge_commit_sha === cached.merge_commit_sha && Date.parse(item.merged_at) === cached.merged_ms) {
          hits++; revalidated++; return cached;
        }
      } catch { /* readItem applies the ordinary failure/floor rule using the same request. */ }
    }
    await readItem(record);
    if (record.reasons[0] === 'request_budget' && !record.fetched_at) notRead++;
    else if (['github', 'gitlab'].includes(record.forge)) fromNetwork++;
    if (record.merged_at) fresh.push(record);
    return record;
  };
  try {
    for (const startKey of mergeTimes.keys()) {
      const chain = new Set();
      let key = startKey;
      while (!chain.has(key)) {
        if (chain.size > 40) { budgetStops.add(key); break; }
        chain.add(key);
        if (!records.has(key)) {
          records.set(key, await readRecord(key));
        }
        key = records.get(key).supersedes?.key;
        if (!key) break;
      }
    }
    // Commit lists can still link usage when merge evidence is unavailable.
    for (const readCommitList of deferredCommitLists) {
      await readCommitList();
    }
    // A later walk can still read a stopped predecessor. Its component stays over budget.
    for (const key of budgetStops) {
      if (!records.has(key)) records.set(key, newRecord(key, mergeTimes.get(key) ?? null));
      records.get(key).reasons.push('chain_budget');
    }
    evidence?.save(fresh, end - PR_HISTORY_MS);
  } finally { evidence?.close(); }
  // One object feeds both the audit line and projects.delivery.coverage.evidence (RFC 0010 section 4).
  const counts = { from_cache: hits, from_network: fromNetwork, revalidated, not_read: notRead, requests_used: used, request_limit: limit };
  audit('note', `delivery metadata: ${counts.from_cache} records from cache (${counts.revalidated} revalidated), ${counts.from_network} from network, ${counts.not_read} not read (request_budget); used ${counts.requests_used} of ${counts.request_limit} requests (${inWindow.length} in-window PRs)`);
  onCounts?.(counts);
  return [...records.values()];
}
