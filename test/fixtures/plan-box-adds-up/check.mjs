// Issue #152: in the plan box, "= $A per week" plus "(+$B)" is the "up to $C" printed beside it.
// other_machines_usd is what the unmetered machines spent; the upper figure holds it scaled to a full weekly limit.
import assert from 'node:assert/strict';
import { blocks, strip } from '../../../src/draw.mjs';
import { demoData } from '../../../src/demo.mjs';

const draw = D => blocks.Receipts(D).map(strip).join('\n');
const box = (full, other, points) => {
  const D = demoData(), p = D.plans.find(x => x.key === 'claude');
  Object.assign(p, { usd_per_full_week: full, other_machines_usd: other, usd_per_full_week_all_machines: Math.round(full + other / (points / 100)) });
  D.plans = [p];
  return draw(D);
};
for (const [full, other, points] of [[640, 96, 135], [2000, 500, 40], [900, 50, 100]]) {
  const text = box(full, other, points);
  const read = re => +(re.exec(text) || assert.fail(`${re} is not in\n${text}`))[1].replace(/,/g, '');
  const week = read(/= \$([\d,]+) per week/), upper = read(/up to +\$([\d,]+) with unmetered/), added = read(/machines \(\+\$([\d,]+)\)/);
  assert.equal(week, full);
  assert.equal(week + added, upper, `$${week} + $${added} is not $${upper}`);
}
// The sample data, as the issue shows it; a plan without unmetered machines has no such line.
assert.match(draw(demoData()), /up to +\$711 with unmetered/);
assert.match(draw(demoData()), /machines \(\+\$71\)/);
const metered = demoData();
metered.plans = metered.plans.filter(p => !p.usd_per_full_week_all_machines);
assert.ok(metered.plans.length);
assert.doesNotMatch(draw(metered), /unmetered|up to/);
console.log('plan-box-adds-up: PASS');
