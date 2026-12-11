import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { isolatedEnvironment } from '../../support/environment.mjs';

const isolated = isolatedEnvironment();
try {
  const clock = path.resolve(import.meta.dirname, '../../support/clock.mjs');
  const collect = path.join(import.meta.dirname, 'collect.mjs');
  execFileSync(process.execPath, ['--import', clock, collect], {
    cwd: isolated.tmp, env: isolated.env, stdio: 'inherit', timeout: 30000,
  });
} finally {
  isolated.cleanup();
}
