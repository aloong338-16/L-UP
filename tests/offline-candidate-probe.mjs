import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { candidatePaths, packageCandidate } from '../runner/c-wasm-package.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = realpathSync(tmpdir());
const temp = mkdtempSync(join(base, 'l-up-offline-candidate-'));
const packaged = process.argv.includes('--packaged');
const canary = join(temp, 'synthetic-library.sqlite');
const marker = 'synthetic-host-marker';
const previous = process.env.LUP_SYNTHETIC_KEY;
const trivial = 'int main(void) { return 0; }';
const fault = { status: 'backend-fault' };

try {
  const candidate = packaged ? candidatePaths(root) : packageCandidate({
    sourceModules: join(root, 'node_modules'),
    launcherPath: join(root, 'build', 'runner', 'l-up-wasm-job.exe'),
    sourceRunner: join(root, 'runner'), destination: join(temp, 'clean install')
  });
  const { openCWasmCandidate } = await import(pathToFileURL(join(candidate.runner, 'c-wasm-runner.mjs')).href);
  const runner = openCWasmCandidate(candidate.destination);
  process.env.LUP_SYNTHETIC_KEY = marker;
  writeFileSync(canary, marker, { flag: 'wx' });
  const filename = JSON.stringify(canary.replaceAll('\\', '/'));
  const compile = await runner.compile(`
    #if __has_include(${filename})
    #error synthetic host file is visible
    #endif
    #include <stdio.h>
    #include <stdlib.h>
    int main(void) {
      if (getenv("LUP_SYNTHETIC_KEY") || fopen(${filename}, "r") || fopen(${filename}, "w")) return 1;
      int a, b;
      if (scanf("%d%d", &a, &b) != 2) return 2;
      if (a == 101) for (;;) {}
      if (a == 102) for (;;) puts("bounded output");
      if (__builtin_wasm_memory_grow(0, 512) != (unsigned long)-1) return 3;
      printf("%d\\n", a > b ? a : b);
    }
  `);
  assert.equal(compile.status, 'compiled', JSON.stringify(compile));
  assert.deepEqual(await runner.run(compile.program, '2 5\n'),
    { status: 'ran', exitCode: 0, stdout: '5\n', stderr: '' });
  assert.deepEqual(await runner.run(compile.program, '-2 -5\n'),
    { status: 'ran', exitCode: 0, stdout: '-2\n', stderr: '' });
  assert.equal(readFileSync(canary, 'utf8'), marker);
  const error = await runner.compile('int main(void) { return missing; }');
  assert.equal(error.status, 'compile-error');
  assert.match(error.diagnostics, /undeclared identifier 'missing'/);
  console.log('PASS: packaged C compiler and runner keep the synthetic host file and key isolated');

  const network = await runner.compile(`
    __attribute__((import_module("wasi_snapshot_preview1"), import_name("sock_send")))
    extern int network(void);
    int main(void) { return network(); }
  `);
  assert.equal(network.status, 'compiled', JSON.stringify(network));
  assert.deepEqual(await runner.run(network.program), { status: 'capability-denied' });
  assert.deepEqual(await runner.run(compile.program, '101 0\n'), { status: 'timeout' });
  assert.deepEqual(await runner.run(compile.program, '102 0\n'), { status: 'output-limit' });
  assert.deepEqual(await runner.run(compile.program, '5 2\n'),
    { status: 'ran', exitCode: 0, stdout: '5\n', stderr: '' });
  console.log('PASS: packaged runner denies network imports, caps memory, time and output, and recovers after timeout');

  // Only a scratch copy is modified; the unpacked candidate remains intact.
  const scratch = candidatePaths(join(temp, 'integrity scratch'));
  mkdirSync(scratch.destination);
  cpSync(candidate.runner, scratch.runner, { recursive: true });
  const changed = openCWasmCandidate(scratch.destination);
  const verifyFault = async label => {
    assert.deepEqual(await changed.compile(trivial), fault, label);
    assert.deepEqual(await changed.run(compile.program), fault, label);
  };
  async function missing(file) {
    const saved = `${file}.original`;
    renameSync(file, saved);
    try {
      await verifyFault(`missing ${file} must disable the runner`);
    } finally {
      renameSync(saved, file);
    }
  }
  await missing(scratch.launcher);
  await missing(scratch.pinPath);
  await missing(join(scratch.bundle, 'node_modules', '@live-codes', 'clang-wasm', 'assets', 'bin', 'lld.wasm.gz'));
  const launcherBytes = readFileSync(scratch.launcher);
  launcherBytes[0] ^= 1;
  writeFileSync(scratch.launcher, launcherBytes);
  await verifyFault('changed launcher must disable the runner');
  console.log('PASS: missing launcher, receipt or toolchain, and a modified launcher all fail closed');
} finally {
  if (previous === undefined) delete process.env.LUP_SYNTHETIC_KEY;
  else process.env.LUP_SYNTHETIC_KEY = previous;
  assert.match(relative(base, realpathSync(temp)), /^l-up-offline-candidate-[^\\/]+$/);
  rmSync(temp, { recursive: true });
}
