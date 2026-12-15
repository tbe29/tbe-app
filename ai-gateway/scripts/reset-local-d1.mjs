import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const gatewayRoot = path.resolve(import.meta.dirname, '..');
const localStateDir = path.join(gatewayRoot, '.wrangler', 'state', 'v3', 'd1');

if (fs.existsSync(localStateDir)) {
  fs.rmSync(localStateDir, { recursive: true, force: true });
  console.log(`Removed local D1 emulator state: ${localStateDir}`);
} else {
  console.log('No local D1 emulator state directory found.');
}

const wranglerBin = path.join(
  gatewayRoot,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler'
);

if (process.platform === 'win32') {
  execFileSync(
    'cmd.exe',
    ['/c', wranglerBin, 'd1', 'migrations', 'apply', 'mylife_ai_workspace_local', '--local'],
    {
      cwd: gatewayRoot,
      stdio: 'inherit',
    }
  )
} else {
  execFileSync(
    wranglerBin,
    ['d1', 'migrations', 'apply', 'mylife_ai_workspace_local', '--local'],
    {
      cwd: gatewayRoot,
      stdio: 'inherit',
    }
  )
}
