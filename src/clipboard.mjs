// Clipboard helper: pass image paths via argv or stdin to avoid shell/AppleScript interpolation.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

export function copyImageToClipboard(image, { platform = process.platform, hasCmd, onRun = () => {} } = {}) {
  const check = hasCmd || (c => spawnSync('which', [c], { stdio: 'ignore' }).status === 0);
  if (platform === 'darwin') {
    onRun('osascript');
    return spawnSync('osascript', [
      '-e', 'on run argv',
      '-e', 'set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)',
      '-e', 'end run',
      '--', image,
    ], { stdio: 'ignore' }).status === 0;
  }
  if (check('wl-copy')) {
    onRun('wl-copy');
    return spawnSync('wl-copy', ['--type', 'image/png'], {
      input: fs.readFileSync(image),
      stdio: ['pipe', 'ignore', 'ignore'],
    }).status === 0;
  }
  if (check('xclip')) {
    onRun('xclip');
    return spawnSync('xclip', ['-selection', 'clipboard', '-t', 'image/png', '-i', image], { stdio: 'ignore' }).status === 0;
  }
  return false;
}
