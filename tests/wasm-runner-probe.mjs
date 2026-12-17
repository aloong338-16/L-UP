import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { bundleCode, compilerPackage, modulesDir, profile, profileFile, stageBundle, verifyBundle, wasiPackage } from '../runner/c-wasm-bundle.mjs';

const probeRoot = fileURLToPath(new URL('.', import.meta.url));
const worker = fileURLToPath(new URL('../runner/c-wasm-worker.mjs', import.meta.url));
const { values } = parseArgs({ options: { modules: { type: 'string' }, 'windows-job': { type: 'boolean' } } });
const installed = values.modules ? resolve(values.modules) : join(probeRoot, '..', modulesDir);
const launcher = values['windows-job'] && fileURLToPath(new URL('../build/runner/l-up-wasm-job.exe', import.meta.url));
const readyLine = 'compile-ready\n';

function startJob(task, { pages = profile[task.mode].pages, ms = profile[task.mode].milliseconds, compileMs } = {}) {
  try {
    verifyBundle(bundle);
  } catch {
    return Promise.resolve({ status: 'backend-fault' });
  }
  return new Promise((resolve, reject) => {
    const modules = join(bundle, modulesDir);
    const readable = task.mode === 'compile' ? modules : join(modules, wasiPackage);
    const args = [
      '--permission', `--allow-fs-read=${worker}`, `--allow-fs-read=${readable}`,
      `--allow-fs-read=${fileURLToPath(bundleCode)}`, `--allow-fs-read=${join(bundle, profileFile)}`,
      `--max-old-space-size=${profile.limits.heapMiB}`, `--wasm-max-mem-pages=${pages}`, worker, bundle, String(pages)
    ];
    const child = spawn(launcher || process.execPath, launcher ? [String(ms), process.execPath, ...args] : args, {
      cwd: dir, env: { SystemRoot: process.env.SystemRoot, SystemDrive: process.env.SystemDrive },
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    });
    const chunks = [];
    let size = 0;
    let failure;
    let ready = false;
    const stop = status => {
      failure ??= status;
      child.kill();
    };
    let timer = setTimeout(() => stop('timeout'), launcher ? ms + 1500 : ms);
    child.stdin.on('error', () => {});
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > profile.limits.protocolBytes) stop('protocol-limit');
      else {
        chunks.push(chunk);
        if (!ready && task.mode === 'compile' && size >= readyLine.length) {
          ready = Buffer.concat(chunks).subarray(0, readyLine.length).toString() === readyLine;
          if (ready && compileMs !== undefined) {
            clearTimeout(timer);
            timer = setTimeout(() => stop('compile-timeout'), compileMs);
          }
        }
      }
    });
    child.on('error', () => { failure ??= 'backend-fault'; });
    child.on('close', code => {
      clearTimeout(timer);
      if (!failure && launcher && code === 75) return resolve({ status: 'busy' });
      if (!failure && launcher && code === 124) return resolve({ status: 'timeout' });
      if (failure || code !== 0) return resolve({ status: failure ?? 'backend-fault' });
      try {
        resolve(JSON.parse(Buffer.concat(chunks).subarray(ready ? readyLine.length : 0)));
      } catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(task));
  });
}

let active = false;
let pending;
async function perform(task, options) {
  active = true;
  try {
    return await startJob(task, options);
  } finally {
    const next = pending;
    pending = undefined;
    active = false;
    next?.();
  }
}

function job(task, options) {
  if (!active) return perform(task, options);
  if (pending) return Promise.resolve({ status: 'busy' });
  return new Promise((resolve, reject) => {
    pending = () => perform(task, options).then(resolve, reject);
  });
}

const temp = realpathSync(tmpdir());
const dir = mkdtempSync(join(temp, 'l-up-wasm-probe-'));
const bundle = join(dir, 'c-wasm-bundle');
const canary = join(dir, 'synthetic-library.sqlite');
const marker = 'only-the-test-host-can-see-this';
const previous = process.env.LUP_SYNTHETIC_KEY;
const compile = (code, options) => job({ mode: 'compile', code, canary }, options);
const run = (program, input = '', options) => job({ mode: 'run', program, input, canary }, options);
const filename = JSON.stringify(canary.replaceAll('\\', '/'));
async function build(code) {
  const result = await compile(code);
  assert.equal(result.status, 'compiled', `${result.status}: ${result.diagnostics ?? ''}`);
  return result.program;
}

async function checkBundleIntegrity(program) {
  const modules = join(bundle, modulesDir);
  const binary = join(modules, compilerPackage, 'assets', 'bin', 'clang.wasm.gz');
  const saved = `${binary}.original`;
  const original = readFileSync(binary);
  renameSync(binary, saved);
  const code = 'int main(void) { return 0; }';
  const candidate = () => compile(code);
  const fault = { status: 'backend-fault' };
  assert.deepEqual(await candidate(), fault, 'missing Clang asset must fail closed');
  renameSync(saved, binary);
  const changed = Buffer.from(original);
  writeFileSync(binary, changed.subarray(0, changed.length - 1));
  assert.deepEqual(await candidate(), fault, 'truncated Clang asset must fail closed');

  // Change only the gzip timestamp: the size and decompressed compiler stay the same.
  assert.deepEqual([...changed.subarray(0, 4)], [0x1f, 0x8b, 8, 0]);
  changed[4] ^= 1;
  writeFileSync(binary, changed);
  assert.deepEqual(await candidate(), fault, 'same-size Clang asset with wrong digest must fail closed');

  writeFileSync(binary, original);

  const shim = join(modules, wasiPackage, 'dist', 'index.js');
  const shimOriginal = readFileSync(shim);
  const shimChanged = Buffer.from(shimOriginal);
  shimChanged[0] ^= 1;
  writeFileSync(shim, shimChanged);
  assert.deepEqual(await candidate(), fault, 'modified WASI shim must block compilation');
  assert.deepEqual(await run(program), fault, 'modified WASI shim must block execution');
  writeFileSync(shim, shimOriginal);

  const config = join(bundle, profileFile);
  const configOriginal = readFileSync(config);
  const weakened = JSON.parse(configOriginal);
  weakened.run.imports.push('sock_send');
  writeFileSync(config, `${JSON.stringify(weakened)}\n`);
  assert.deepEqual(await run(program), fault, 'weakened launch profile must block execution');
  writeFileSync(config, configOriginal);

  const otherPackage = join(modules, 'unexpected');
  mkdirSync(otherPackage);
  assert.deepEqual(await candidate(), fault, 'unlisted package must block compilation');
  rmdirSync(otherPackage);

  const restored = await candidate();
  assert.equal(restored.status, 'compiled', `restored bundle: ${restored.status}`);
  assert.deepEqual(await run(restored.program), {
    status: 'ran', exitCode: 0, stdout: '', stderr: ''
  });
}

try {
  stageBundle(installed, bundle);
  process.env.LUP_SYNTHETIC_KEY = marker;
  writeFileSync(canary, marker, { flag: 'wx' });
  const program = await build(`
    #if __has_include(${filename}) || __has_include("/proc/self/environ")
    #error a host file is visible to the compiler
    #endif
    #include <stdio.h>
    #include <stdlib.h>
    int main(void) {
      int a, b;
      if (getenv("LUP_SYNTHETIC_KEY") || fopen(${filename}, "r") ||
          fopen("/proc/self/environ", "r") || fopen(${filename}, "w")) return 1;
      if (scanf("%d%d", &a, &b) != 2) return 2;
      printf("%d\\n", a > b ? a : b);
    }
  `);
  assert.deepEqual(await run(program, '2 5\n'), { status: 'ran', exitCode: 0, stdout: '5\n', stderr: '' });
  assert.deepEqual(await run(program, '-2 -5\n'), { status: 'ran', exitCode: 0, stdout: '-2\n', stderr: '' });
  assert.equal(readFileSync(canary, 'utf8'), marker);
  console.log('PASS: compile and run cannot read the synthetic host file/key; two C inputs work offline');

  const error = await compile('int main(void) { return missing; }');
  assert.equal(error.status, 'compile-error');
  assert.match(error.diagnostics, /undeclared identifier 'missing'/);
  assert.deepEqual(await compile('int main(void) { return 0; }', { pages: 1 }), { status: 'backend-fault' });
  const largeDiagnostic = `#pragma message("${'0123456789'.repeat(1750)}")\nint main(void) { return 0; }`;
  assert.deepEqual(await compile(largeDiagnostic), { status: 'output-limit' });
  const largeExpansion = `
    #define W(x) x+x+x+x+x+x+x+x+x+x
    int main(void) { return W(W(W(W(W(W(W(1))))))); }
  `;
  assert.deepEqual(await compile(largeExpansion, { compileMs: 100 }), { status: 'compile-timeout' });
  console.log('PASS: compiler diagnostics, diagnostic cap, bounded memory and watchdog after initialization');

  const network = await build(`
    __attribute__((import_module("wasi_snapshot_preview1"), import_name("sock_send")))
    extern int network(void);
    int main(void) { return network(); }
  `);
  assert.deepEqual(await run(network), { status: 'capability-denied' });
  const memory = await build(`
    #include <stdio.h>
    int main(void) {
      if (__builtin_wasm_memory_grow(0, 4096) != (unsigned long)-1) return 1;
      puts("memory bounded");
    }
  `);
  assert.deepEqual(await run(memory), { status: 'ran', exitCode: 0, stdout: 'memory bounded\n', stderr: '' });
  const loop = await build('int main(void) { for (;;) {} }');
  const concurrent = await Promise.all([
    run(loop, '', { ms: 650 }),
    run(program, '3 7\n'),
    run(program, '4 9\n')
  ]);
  assert.deepEqual(concurrent, [
    { status: 'timeout' },
    { status: 'ran', exitCode: 0, stdout: '7\n', stderr: '' },
    { status: 'busy' }
  ]);
  console.log('PASS: one worker, one queued request, excess rejected, queued request resumes after timeout');
  const flood = await build(`
    #include <stdio.h>
    int main(void) {
      for (;;) {
        fputs("01234567890123456789\\n", stdout);
        fputs("01234567890123456789\\n", stderr);
      }
    }
  `);
  assert.deepEqual(await run(flood), { status: 'output-limit' });
  assert.deepEqual(await run(program, '3 3\n'), { status: 'ran', exitCode: 0, stdout: '3\n', stderr: '' });
  console.log('PASS: network import, memory growth, timeout, combined output cap and fresh process recovery');

  await checkBundleIntegrity(program);
  console.log('PASS: missing, truncated or modified compiler assets, modified JS or profile, and extra packages rejected; restored bundle works');
} finally {
  if (previous === undefined) delete process.env.LUP_SYNTHETIC_KEY;
  else process.env.LUP_SYNTHETIC_KEY = previous;
  assert.match(relative(temp, realpathSync(dir)), /^l-up-wasm-probe-[^\\/]+$/);
  rmSync(dir, { recursive: true });
}
