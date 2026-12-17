import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { candidatePaths, readLauncherPin, verifyLauncher } from '../runner/c-wasm-package.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const candidate = candidatePaths(root);
const packaged = process.argv.includes('--packaged');
const launcher = packaged ? candidate.launcher : join(root, 'build', 'runner', 'l-up-wasm-job.exe');
if (packaged) verifyLauncher(launcher, readLauncherPin(candidate.pinPath));
const base = realpathSync(tmpdir());
const dir = mkdtempSync(join(base, 'l-up-job-probe-'));
const copyDir = join(dir, 'second install');
const copy = join(copyDir, 'l-up-wasm-job.exe');
const active = new Set();

function start(exe, js, { ms = 1500, input = '', args = [] } = {}) {
  const child = spawn(exe, [String(ms), process.execPath, '--eval', js, '--', ...args], {
    cwd: dir, windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot, LUP_SYNTHETIC_KEY: 'synthetic-only' },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  active.add(child);
  let stdout = '';
  let stderr = '';
  const firstLine = new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.includes('\n')) resolve(stdout.split('\n')[0]);
    });
    child.once('close', () => reject(new Error(`No launcher test response: ${stdout}${stderr}`)));
  });
  firstLine.catch(() => {});
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      active.delete(child);
      resolve({ code, signal, stdout, stderr });
    });
  });
  return { child, done, firstLine };
}

function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

async function reclaimed(pid) {
  for (let attempt = 0; running(pid) && attempt < 50; attempt++) await wait(20);
  assert.equal(running(pid), false, `worker PID ${pid} survived after its launcher`);
}

const exchange = `
  let input = '';
  process.stdin.setEncoding('utf8').on('data', chunk => { input += chunk; }).on('end', () => {
    console.log(JSON.stringify([input, process.argv.slice(1), !!process.env.LUP_SYNTHETIC_KEY]));
  });
`;
const hold = `console.log(process.pid); setInterval(() => {}, 1000);`;
const wouldStart = `console.log('unexpected-worker');`;

try {
  mkdirSync(copyDir);
  copyFileSync(launcher, copy);
  const args = ['has space', 'quote " and trailing\\', ''];
  const normal = await start(launcher, exchange, { input: 'synthetic stdin\n', args }).done;
  assert.equal(normal.code, 0, normal.stderr);
  assert.deepEqual(JSON.parse(normal.stdout), ['synthetic stdin\n', args, false]);
  assert.deepEqual(await start(launcher, wouldStart, { ms: 12001 }).done,
    { code: 78, signal: null, stdout: '', stderr: '' });
  console.log('PASS: bounded launch settings, isolated environment, and private byte streams');

  const timed = start(launcher, hold, { ms: 2200 });
  const timedPid = Number(await timed.firstLine);
  assert.ok(Number.isInteger(timedPid) && timedPid > 0 && running(timedPid));
  assert.deepEqual(await start(copy, wouldStart).done, { code: 75, signal: null, stdout: '', stderr: '' });
  assert.equal((await timed.done).code, 124);
  await reclaimed(timedPid);
  assert.equal((await start(copy, exchange).done).code, 0);
  console.log('PASS: separate copies share one job; native deadline reclaims the worker');

  const interrupted = start(copy, hold, { ms: 10000 });
  const interruptedPid = Number(await interrupted.firstLine);
  assert.ok(Number.isInteger(interruptedPid) && interruptedPid > 0 && running(interruptedPid));
  assert.equal(interrupted.child.kill(), true);
  await interrupted.done;
  await reclaimed(interruptedPid);
  assert.equal((await start(launcher, exchange).done).code, 0);
  console.log('PASS: killing the launcher reclaims its worker and releases the shared job');

  const processLimit = `
    const { spawnSync } = require('node:child_process');
    const child = spawnSync(process.execPath, ['--version'], { windowsHide: true });
    console.log(JSON.stringify([child.pid, !!child.error]));
  `;
  const result = await start(launcher, processLimit).done;
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [0, true], 'Windows allowed a third job process');

  const commitLimit = `
    const small = new WebAssembly.Memory({ initial: 16 });
    if (small.buffer.byteLength !== 1024 * 1024) process.exit(1);
    try {
      new WebAssembly.Memory({ initial: 769 * 16 });
      console.log('unexpected-memory');
    } catch (error) {
      console.log(error.name);
    }
  `;
  const memory = await start(launcher, commitLimit).done;
  assert.equal(memory.code, 0, memory.stderr);
  assert.equal(memory.stdout.trim(), 'RangeError', 'Windows allowed a 769 MiB worker allocation');
  console.log('PASS: Windows denied a third process and a 769 MiB allocation inside the shared job');
} finally {
  for (const child of active) {
    const closed = new Promise(resolve => child.once('close', resolve));
    child.kill();
    await closed;
  }
  assert.match(relative(base, realpathSync(dir)), /^l-up-job-probe-[^\\/]+$/);
  rmSync(dir, { recursive: true });
}
