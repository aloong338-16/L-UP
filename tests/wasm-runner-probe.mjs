import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const worker = fileURLToPath(new URL('./wasm-probe-worker.mjs', import.meta.url));
const modules = fileURLToPath(new URL('./toolchains/c-wasm/node_modules', import.meta.url));
const pageCount = { compile: 4096, run: 512 };
const readyLine = 'compile-ready\n';

function job(task, { pages = pageCount[task.mode], ms = task.mode === 'compile' ? 12000 : 2000, compileMs } = {}) {
  return new Promise((resolve, reject) => {
    const readable = task.mode === 'compile' ? modules : join(modules, '@bjorn3', 'browser_wasi_shim');
    const child = spawn(process.execPath, [
      '--permission', `--allow-fs-read=${worker}`, `--allow-fs-read=${readable}`,
      '--max-old-space-size=128', `--wasm-max-mem-pages=${pages}`, worker, String(pages)
    ], {
      cwd: tmpdir(), env: { SystemRoot: process.env.SystemRoot, SystemDrive: process.env.SystemDrive },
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
    let timer = setTimeout(() => stop('timeout'), ms);
    child.stdin.on('error', () => {});
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 384 * 1024) stop('protocol-limit');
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
      if (failure || code !== 0) return resolve({ status: failure ?? 'backend-fault' });
      try {
        resolve(JSON.parse(Buffer.concat(chunks).subarray(ready ? readyLine.length : 0)));
      } catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(task));
  });
}

const temp = realpathSync(tmpdir());
const dir = mkdtempSync(join(temp, 'l-up-wasm-probe-'));
const canary = join(dir, 'synthetic-library.sqlite');
const marker = 'only-the-test-host-can-see-this';
const previous = process.env.LUP_SYNTHETIC_KEY;
process.env.LUP_SYNTHETIC_KEY = marker;
writeFileSync(canary, marker, { flag: 'wx' });
const compile = (code, options) => job({ mode: 'compile', code, canary }, options);
const run = (program, input = '', options) => job({ mode: 'run', program, input, canary }, options);
const filename = JSON.stringify(canary.replaceAll('\\', '/'));
async function build(code) {
  const result = await compile(code);
  assert.equal(result.status, 'compiled', `${result.status}: ${result.diagnostics ?? ''}`);
  return result.program;
}

try {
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
  assert.deepEqual(await run(loop, '', { ms: 650 }), { status: 'timeout' });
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
} finally {
  if (previous === undefined) delete process.env.LUP_SYNTHETIC_KEY;
  else process.env.LUP_SYNTHETIC_KEY = previous;
  assert.match(relative(temp, realpathSync(dir)), /^l-up-wasm-probe-[^\\/]+$/);
  rmSync(dir, { recursive: true });
}
