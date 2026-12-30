// Executable Chrome replacement for isolated CLI fixtures. No browser or network.
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

const crc = bytes => {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
};
export function fixturePng(width = 1600, height = 900, filter = 0) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4);
    size.writeUInt32BE(data.length); sum.writeUInt32BE(crc(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width * 3 + 1) * height, filter))), chunk('IEND', Buffer.alloc(0))]);
}
export function installChromeStub(bin) {
  const executable = path.join(bin, 'fixture-chrome');
  fs.writeFileSync(executable, `#!${process.execPath}\nimport { chromeMain } from ${JSON.stringify(import.meta.url)}; chromeMain();\n`, { mode: 0o755 });
  return executable;
}
export function recordChromeCall(args) {
  const html = args.find(a => a.startsWith('file://')).slice(7);
  const profile = args.find(a => a.startsWith('--user-data-dir='))?.slice(16);
  if (profile) { fs.mkdirSync(profile, { recursive: true }); fs.writeFileSync(path.join(profile, 'sentinel'), 'synthetic profile'); }
  fs.appendFileSync(process.env.FIXTURE_CHROME_TRACE, JSON.stringify({ command: 'headless-chrome', args,
    png: args.find(a => a.startsWith('--screenshot='))?.slice(13), html, source: fs.readFileSync(html, 'utf8'),
    profile, scratch: profile ? fs.realpathSync(path.dirname(profile)) : null,
    scratchMode: profile ? fs.statSync(path.dirname(profile)).mode & 0o777 : null,
    mode: process.env.FIXTURE_CHROME_MODE }) + '\n');
}
export function chromeMain() {
  const args = process.argv.slice(2), png = args.find(a => a.startsWith('--screenshot='))?.slice(13);
  const mode = process.env.FIXTURE_CHROME_MODE || 'exit0';
  recordChromeCall(args);
  if (!['none', 'no-write-zero'].includes(mode)) {
    let bytes = fixturePng(mode === 'wrong-size' ? 1 : 1600, mode === 'wrong-size' ? 1 : 900);
    if (mode === 'invalid') bytes = Buffer.from('not a PNG');
    if (mode === 'broken-exit2') bytes[bytes.indexOf('IDAT') + 4] ^= 0xff;      // well formed, but the picture data does not unpack
    if (mode === 'short-exit2') { bytes = fixturePng(1, 1); const full = fixturePng(); full.copy(bytes, 0, 0, 33); }      // names 1600x900, holds one pixel
    if (mode === 'filter-exit2') bytes = fixturePng(1600, 900, 5);      // unpacks to the right size, with a row filter that does not exist
    if (mode === 'crc-exit2') bytes[29] ^= 0xff;
    if (mode === 'truncated') bytes = bytes.subarray(0, bytes.length - 15);
    fs.writeFileSync(png, bytes);
    if (mode === 'old') fs.utimesSync(png, 1, 1);
  }
  if (mode === 'timeout') {
    // The preload fires the parent's real timeout callback only after this image
    // is complete, and that callback kills this process. Stay alive until then:
    // no race with machine load (#250). The 12 s safety net only ends a broken
    // timeout path, whose exit 88 then fails the fixture's SIGTERM assertion.
    fs.writeFileSync(path.join(path.dirname(png), 'ready'), 'ready');
    setTimeout(() => process.exit(88), 12000);
  } else if (mode === 'signal') process.kill(process.pid, 'SIGTERM');
  else process.exit(['exit2', 'broken-exit2', 'short-exit2', 'filter-exit2', 'crc-exit2', 'none'].includes(mode) ? 2 : 0);
}
