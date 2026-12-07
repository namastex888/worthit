import fs from 'node:fs';
import path from 'node:path';

const name = 'settings.json in your worthit store (WORTHIT_HOME)';
const warned = new Set();
function warnOnce(kind, message) {
  if (warned.has(kind)) return;
  warned.add(kind);
  console.error(`worthit: ${message}`);
}

function readSettings(home, forScan) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'));
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) return { value };
    return { error: `${name} could not be parsed` };
  } catch (error) {
    if (error.code === 'ENOENT') return { value: {} };
    const message = `${name} could not be ${error instanceof SyntaxError ? 'parsed' : 'read'}`;
    if (forScan) throw new Error(message + '.');
    return { error: message };
  }
}

export function settings(home, { forScan = false } = {}) {
  const result = readSettings(home, forScan);
  if (result.error) warnOnce('read', result.error + '; it was ignored.');
  return result.value ?? {};
}

export function saveSettings(home, patch) {
  const result = readSettings(home);
  if (result.error) return warnOnce('save', result.error + '; settings were not saved. Repair or remove it.');
  try {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ ...result.value, ...patch }));
  } catch { /* not fatal */ }
}
