// F12 regression: share --demo honors NO_FILES and skips settings; clipboard copy uses argv/stdin with zero shell or AppleScript interpolation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedEnvironment } from '../../support/environment.mjs';
import { installChromeStub, fixturePng } from '../../support/chrome-stub.mjs';
import { demoData } from '../../../src/demo.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const support = path.join(root, 'test/support');
const isolated = isolatedEnvironment(), { tmp, bin, python, env } = isolated;
const chromeStub = installChromeStub(bin);
const chromeTrace = path.join(tmp, 'chrome-trace.jsonl');
Object.assign(env, {
  NODE_OPTIONS: `--import=${path.join(support, 'clock.mjs')}`,
  PYTHONPATH: support,
  WORTHIT_TEST_CHROME: chromeStub,
  FIXTURE_CHROME_TRACE: chromeTrace,
  FIXTURE_CHROME_MODE: 'exit0',
});

try {
  // Case A: worthit share --demo --ai no must NOT write PNG files and must NOT read settings.json.
  const demoStore = path.join(tmp, 'demo-store');
  fs.mkdirSync(demoStore, { recursive: true });
  fs.writeFileSync(path.join(demoStore, 'settings.json'), '{invalid-json');
  const demoCwd = path.join(tmp, 'demo-cwd');
  fs.mkdirSync(demoCwd);

  const rDemo = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), 'share', 'allowance', '--demo', '--ai', 'no'], {
    cwd: demoCwd, env: { ...env, WORTHIT_HOME: demoStore }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });
  assert.equal(rDemo.status, 0, rDemo.stderr);
  const demoOut = JSON.parse(rDemo.stdout);
  assert.equal(demoOut.image, null, 'share --demo must not write or return a PNG image');
  assert.deepEqual(fs.readdirSync(demoCwd), [], 'share --demo must leave cwd completely empty');

  // Also test share with a custom topic and --demo when settings.json names an agent: --demo must ignore settings.json.
  fs.writeFileSync(path.join(demoStore, 'settings.json'), JSON.stringify({ last: { agent: 'claude' } }));
  const rDemoCustom = spawnSync(process.execPath, [path.join(root, 'bin/worthit.mjs'), 'share', 'custom topic', '--demo'], {
    cwd: demoCwd, env: { ...env, WORTHIT_HOME: demoStore }, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000,
  });
  assert.equal(rDemoCustom.status, 0, rDemoCustom.stderr);
  const customOut = JSON.parse(rDemoCustom.stdout);
  assert.equal(customOut.image, null);
  assert.deepEqual(fs.readdirSync(demoCwd), []);

  // Case B: Untrusted cwd name with quotes / command substitution must never execute or interpolate in clipboard commands.
  const trickyCwd = path.join(tmp, 'dir"$(touch pwn)');
  fs.mkdirSync(trickyCwd);
  const pwnFile = path.join(trickyCwd, 'pwn');
  const osaTrace = path.join(tmp, 'osascript-trace.json');
  fs.writeFileSync(path.join(bin, 'osascript'), `#!${process.execPath}
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(osaTrace)}, JSON.stringify(process.argv.slice(2)));
process.exit(0);
`, { mode: 0o755 });

  const shareStore = path.join(tmp, 'share-store');
  fs.mkdirSync(shareStore, { recursive: true });
  fs.writeFileSync(path.join(shareStore, 'last.json'), JSON.stringify(demoData()));

  if (process.platform === 'darwin') {
    const ptyRes = spawnSync(python, ['-c', `
import os, pty, select, subprocess, sys
master, slave = pty.openpty()
p = subprocess.Popen(
    [sys.argv[1], sys.argv[2], 'share', 'allowance', '--ai', 'no'],
    stdin=slave, stdout=slave, stderr=slave, cwd=sys.argv[3], close_fds=True
)
os.close(slave)
buf = b''
while True:
    r, _, _ = select.select([master], [], [], 10.0)
    if not r:
        break
    try:
        chunk = os.read(master, 4096)
    except OSError:
        break
    if not chunk:
        break
    buf += chunk
    if b'Open X' in buf:
        os.write(master, b'n\\n')
        buf = b''
rc = p.wait(timeout=15)
os.close(master)
sys.exit(rc)
`, process.execPath, path.join(root, 'bin/worthit.mjs'), trickyCwd], {
      env: { ...env, WORTHIT_HOME: shareStore }, encoding: 'utf8', timeout: 30000,
    });
    assert.equal(ptyRes.status, 0, ptyRes.stderr + ptyRes.stdout);
    assert.equal(fs.existsSync(pwnFile), false, 'clipboard copy must not execute $(touch pwn)');
    const osaArgs = JSON.parse(fs.readFileSync(osaTrace, 'utf8'));
    assert.ok(osaArgs.includes('--'), 'osascript must receive -- separator before file path');
    assert.equal(osaArgs.at(-1), path.join(fs.realpathSync(trickyCwd), '2026-11-14-worthit-share-allowance.png'), 'image path passed as argv item, not interpolated');
    for (const arg of osaArgs.slice(0, -1)) assert.ok(!arg.includes('touch pwn'), 'image path must not be interpolated inside -e script');
  }

  // Case C: Verify copyImageToClipboard helper directly for both darwin (osascript) and linux (wl-copy without sh).
  const { copyImageToClipboard } = await import('../../../src/clipboard.mjs');
  const testPng = path.join(trickyCwd, 'card.png');
  const pngBytes = fixturePng(100, 100);
  fs.writeFileSync(testPng, pngBytes);

  const wlIn = path.join(tmp, 'wl-stdin.bin');
  const wlArgs = path.join(tmp, 'wl-args.json');
  const shCalled = path.join(tmp, 'sh-called');
  fs.writeFileSync(path.join(bin, 'wl-copy'), `#!${process.execPath}
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(wlArgs)}, JSON.stringify(process.argv.slice(2)));
fs.writeFileSync(${JSON.stringify(wlIn)}, fs.readFileSync(0));
process.exit(0);
`, { mode: 0o755 });
  // Place a trap sh in a dedicated PATH dir to prove wl-copy does NOT invoke sh -c.
  const trapBin = path.join(tmp, 'trap-bin');
  fs.mkdirSync(trapBin);
  fs.copyFileSync(path.join(bin, 'wl-copy'), path.join(trapBin, 'wl-copy'));
  fs.copyFileSync(path.join(bin, 'osascript'), path.join(trapBin, 'osascript'));
  fs.writeFileSync(path.join(trapBin, 'sh'), `#!/bin/sh\ntouch '${shCalled}'\nexit 99\n`, { mode: 0o755 });

  const script = `import assert from 'node:assert/strict';
import { copyImageToClipboard } from ${JSON.stringify(path.join(root, 'src/clipboard.mjs'))};
assert.equal(copyImageToClipboard(${JSON.stringify(testPng)}, { platform: 'darwin', hasCmd: () => false }), true);
assert.equal(copyImageToClipboard(${JSON.stringify(testPng)}, { platform: 'linux', hasCmd: c => c === 'wl-copy' }), true);
`;
  const rHelper = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: trickyCwd, env: { ...env, PATH: `${trapBin}:${bin}` }, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(rHelper.status, 0, rHelper.stderr);
  assert.equal(fs.existsSync(shCalled), false, 'wl-copy must not invoke sh');
  assert.equal(fs.existsSync(pwnFile), false, 'pwn must never be created');
  assert.deepEqual(JSON.parse(fs.readFileSync(wlArgs, 'utf8')), ['--type', 'image/png']);
  assert.equal(Buffer.compare(fs.readFileSync(wlIn), pngBytes), 0, 'wl-copy receives exact PNG bytes on stdin');

  console.log('share-demo-and-clipboard: PASS');
} finally {
  isolated.cleanup();
}
