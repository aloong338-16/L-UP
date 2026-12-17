import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32' || process.arch !== 'x64' || !process.env.SystemRoot)
  throw new Error('Build the Windows job launcher using x64 Node.js on Windows.');

const root = fileURLToPath(new URL('../', import.meta.url));
const compiler = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const output = join(root, 'build', 'runner');
mkdirSync(output, { recursive: true });
const result = spawnSync(compiler, [
  '/noconfig', '/nologo', '/reference:System.dll', '/platform:x64', '/target:exe', '/optimize+', '/warnaserror+',
  `/out:${join(output, 'l-up-wasm-job.exe')}`, join(root, 'runner', 'windows-job-launcher.cs')
], { cwd: root, windowsHide: true, stdio: 'inherit' });
if (result.error) throw result.error;
if (result.status !== 0) throw new Error('Windows job launcher build failed.');
console.log(join(output, 'l-up-wasm-job.exe'));
