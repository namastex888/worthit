import { comparisonReasons, diagnostics, errorDetail, floorLabel } from './evidence.mjs';
// RFC 0003: checkpoint comparisons carry their own machine-coverage proof.
import './quiet.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { openStore, storeSchemaVersion } from './store.mjs';
import { usd } from './draw.mjs';
import { retirementBlocks } from './hosts.mjs';
import { retainedUnitOverlapsWeek } from './collect.mjs';
import { roundPercent } from './percent.mjs';

// buildData's own word on this week: false when a machine, a folder or a log was not read, also when no list names it.
// A run saved before projects existed has only the lists, and kept days and retirements count when they touch its week.
// A machine that never answered is in no list there: only the Claude plan shows it, a floor whenever any machine was not read.
export function usageIncomplete(D) {
  if (D.projects?.coverage) return D.projects.coverage.machines === false;
  const end = Date.parse(D.generated_at);
  return [D.machines_missing, D.machines_left_out, D.scan_errors, retirementBlocks(D.machines_retired || [], end)].some(x => x?.length) ||
    (D.plans || []).some(p => p.key === 'claude' && p.proof !== 'measured') || (D.machines_retained || []).some(x => (x.units || []).some(u => retainedUnitOverlapsWeek(u, end)));
}

export const allowanceText = data => {
  const lines = data.plans.map(p => `${p.plan.toLowerCase()} ${usd(p.usd_per_full_week)}${p.proof !== 'measured' ? ' (' + floorLabel(p) + ')' : p.change_vs_last_week_pct == null ? '' : ` (${p.change_vs_last_week_pct === 0 ? '' : p.change_vs_last_week_pct > 0 ? '▲' : '▼'}${Math.abs(p.change_vs_last_week_pct)}% vs the week before)`}${p.proof === 'measured' && p.retirement_note ? ` · ${p.retirement_note}` : ''}`);
  return `weekly ai allowance check, week to ${data.week.to}.. what one full weekly limit was worth at api prices:\n${lines.join('\n')}\npriced at API list rates, from my local logs: npx worthit`;
};

export function openWeekly(home) {
  fs.mkdirSync(home, { recursive: true });
  const db = openStore(path.join(home, 'worthit.db'));
  if (storeSchemaVersion(db) <= 1)
    db.exec('CREATE TABLE IF NOT EXISTS weekly (generated_at TEXT PRIMARY KEY, week_to TEXT, safe INTEGER, json TEXT)');
  return db;
}

export function weeklyBaseline(db, data) {
  const row = db.prepare(`SELECT json FROM weekly
    WHERE generated_at < ? AND week_to <= date(?, '-6 days')
    ORDER BY generated_at DESC LIMIT 1`).get(data.generated_at, data.week.to);
  if (!row) return null;
  const previous = JSON.parse(row.json);
  return { generated_at: previous.generated_at, week_to: previous.week.to,
    source_roots: previous.source_roots,
    plans: previous.plans.filter(p => ['measured', 'floor'].includes(p.proof)).map(({ plan, usd_per_full_week, proof, not_compared, has_unpriced }) => ({ plan, usd_per_full_week, not_compared: not_compared || [],
      ...(typeof has_unpriced === 'boolean' ? { has_unpriced } : {}),
      proof: retirementBlocks(data.machines_retired || [], Date.parse(previous.generated_at)).length ? 'floor' : proof })) };
}

// Mutate the drawing data before either the fixed template or card reads it.
// In particular, discard every change supplied by the ordinary run's ledger.
export function prepareWeekly(data, comparedWith) {
  data.machines_missing ||= []; data.machines_left_out ||= []; data.machines_retained ||= [];
  const moved = [];
  const roots = data.source_roots || [];
  // Stage B preserves default-only behavior; C owns legacy unknown-baseline guards.
  const rootsPresent = roots.length > 0 || !!comparedWith?.source_roots?.length;
  const currentUnpricedPlans = [];
  for (const plan of data.plans) {
    const hadUnpriced = plan.has_unpriced === true;
    if (hadUnpriced) currentUnpricedPlans.push(plan);
    if (roots.length || hadUnpriced) plan.proof = 'floor';
    const previous = comparedWith?.plans.find(p => p.plan === plan.plan);
    plan.not_compared = comparisonReasons(plan, previous, rootsPresent);
    const pct = !plan.not_compared.length && plan.has_unpriced === false
      ? 100 * (plan.usd_per_full_week - previous.usd_per_full_week) / previous.usd_per_full_week : null;
    plan.change_vs_last_week_pct = pct == null ? null : roundPercent(pct);
    if (plan.change_vs_last_week_pct != null && Math.abs(plan.change_vs_last_week_pct) > 5) moved.push({ plan: plan.plan, from: previous.usd_per_full_week,
      to: plan.usd_per_full_week, pct: plan.change_vs_last_week_pct });
  }
  const reasons = [];
  for (const root of roots) {
    for (const reason of root.reasons?.length ? root.reasons : ['legacy_coverage_unknown']) reasons.push(`${root.id}: ${reason}${root.lifecycle === 'retired' && !root.last_scan_at ? ' (retired with no saved scan, as stated by you)' : ''}`);
  }
  for (const row of data.machines_missing) reasons.push(`${row.machine}: no fresh answer${row.saved_scan_at ? ' (saved scan used)' : ''}`);
  const scanErrors = (data.scan_errors || []).map(row => ({ machine: row.machine, ...diagnostics(row) })).filter(row => row.error_count);
  for (const row of scanErrors) {
    reasons.push(`${row.machine}: scan error (${row.error_count ?? row.errors?.length ?? 1}): ${errorDetail(row)}`);
  }
  for (const machine of data.machines_left_out) reasons.push(`${machine}: saved machine with usage left out`);
  const end = Date.parse(data.generated_at);
  for (const row of data.machines_retained) for (const unit of row.units) {
    if (retainedUnitOverlapsWeek(unit, end)) reasons.push(`${row.machine}: retained ${unit.day} ${unit.provider} (lost logs inside this week)`);
  }
  const unpricedModels = data.unpriced_models_output_tokens || {};
  if (currentUnpricedPlans.length) {
    const detail = Object.keys(unpricedModels).length
      ? Object.entries(unpricedModels).map(([m, tok]) => `${m} (${tok} out)`).join(', ')
      : currentUnpricedPlans.map(p => p.plan).join(', ');
    reasons.push(`unpriced models excluded from API dollars: ${detail}`);
  }
  return { week: data.week, generated_at: data.generated_at, text: '', image: null,
    source_roots: roots,
    plans: data.plans.map(({ plan, usd_per_full_week, times_plan_price, proof, change_vs_last_week_pct, not_compared, retirement_note, has_unpriced }) =>
      ({ plan, usd_per_full_week, times_plan_price, proof, change_vs_last_week_pct, not_compared, ...(typeof has_unpriced === 'boolean' ? { has_unpriced } : {}), ...(retirement_note ? { retirement_note } : {}) })),
    machines_read: data.machines, machines_missing: data.machines_missing, machines_left_out: data.machines_left_out,
    machines_retired: data.machines_retired || [], machines_retained: data.machines_retained, scan_errors: scanErrors,
    unpriced_models_output_tokens: unpricedModels, compared_with: comparedWith,
    moved, safe_to_post: !reasons.length, reasons };
}

export function saveWeekly(db, checkpoint) {
  db.prepare('INSERT INTO weekly (generated_at, week_to, safe, json) VALUES (?, ?, ?, ?)')
    .run(checkpoint.generated_at, checkpoint.week.to, +checkpoint.safe_to_post, JSON.stringify(checkpoint));
}
