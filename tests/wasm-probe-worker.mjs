import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

// This candidate is deliberately disconnected from createApp and the learning library.
const modules = new URL('./toolchains/c-wasm/node_modules/', import.meta.url);
const assets = new URL('@live-codes/clang-wasm/assets/', modules);
const origin = new URL('https://l-up-compiler.invalid/');
const pins = new Map([
  ['runtime-manifest.v1.json', [876, '1420808d0391ff2d8a2fdf2a9f6bbce8f728e06b1ed1651029ed80b226101444']],
  ['bin/memfs.wasm.gz', [38702, 'cbca9e27ceafbca840603a39fc71e4f83bfb085237c8eab84fd0401ac76806c7']],
  ['bin/clang.wasm.gz', [15721977, 'b1174438d9a67b7ff11e623541b9a0572c024a9e798084b9b021dd9da2da0874']],
  ['bin/lld.wasm.gz', [7837837, 'f842a9b5df3c6d326f0260bfd313c11c2e22bc8b8ae0387deede9a4af55779cd']],
  ['bin/sysroot.tar.gz', [5401380, '195e8083bace1baf86014f134a210db354cd77825988eaac7d262161cf496c4f']]
]);
const outputBytes = 16 * 1024;
const programBytes = 256 * 1024;
const memoryBytes = 32 * 1024 * 1024;
const outputLimit = new Error('output-limit');
const protocol = 'wasi_snapshot_preview1';
const allowedImports = new Set([
  'args_get', 'args_sizes_get', 'environ_get', 'environ_sizes_get', 'proc_exit',
  'fd_close', 'fd_fdstat_get', 'fd_fdstat_set_flags', 'fd_filestat_get',
  'fd_read', 'fd_write', 'fd_seek', 'fd_prestat_get', 'fd_prestat_dir_name', 'path_open',
  'clock_time_get', 'clock_res_get', 'random_get'
]);

function asset(path) {
  const pin = pins.get(path);
  if (!pin) throw new Error('unknown compiler asset');
  const [bytes, digest] = pin;
  const file = new URL(path, assets);
  if (statSync(file).size !== bytes) throw new Error('compiler asset size mismatch');
  const contents = readFileSync(file);
  if (contents.length !== bytes || createHash('sha256').update(contents).digest('hex') !== digest)
    throw new Error('compiler asset integrity mismatch');
  return contents;
}

async function compile(code) {
  const { BrowserClangRuntime } = await import(new URL('@wasm-idle/llvm-core/dist/clang/src/index.js', modules));
  class LocalClang extends BrowserClangRuntime {
    run(module, out, ...args) {
      if (args[0] === 'wasm-ld') args.push('--strip-debug');
      return super.run(module, out, ...args);
    }
  }
  let diagnostics = '';
  let over = false;
  const runtime = new LocalClang({
    runtimeBaseUrl: origin,
    manifest: JSON.parse(asset('runtime-manifest.v1.json')),
    maxAssetBytes: 96 * 1024 * 1024,
    log: true,
    stdout(chunk) {
      over ||= Buffer.byteLength(diagnostics) + Buffer.byteLength(chunk) > outputBytes;
      if (over) throw outputLimit;
      diagnostics += chunk;
    },
    fetchImpl(url) {
      const address = new URL(url);
      if (address.origin !== origin.origin || address.search || address.hash) throw new Error('no network');
      return Promise.resolve(new Response(asset(address.pathname.slice(1))));
    }
  });
  await runtime.ready;
  process.stdout.write('compile-ready\n');
  try {
    const artifact = await runtime.compileArtifact(code, {
      fileName: 'main.c', language: 'C', compileArgs: ['-std=c17', '-O0', '-ferror-limit', '10'],
      maxWasmMemoryBytes: memoryBytes
    });
    if (over) throw outputLimit;
    if (artifact.bytes.byteLength > programBytes) return { status: 'artifact-limit', bytes: artifact.bytes.byteLength };
    return { status: 'compiled', program: Buffer.from(artifact.bytes).toString('base64') };
  } catch (error) {
    if (over || error === outputLimit) return { status: 'output-limit' };
    if (error instanceof WebAssembly.RuntimeError || error instanceof RangeError) return { status: 'compiler-fault' };
    return { status: 'compile-error', diagnostics };
  }
}

async function run(program, input) {
  const { WASI, Fd, wasi } = await import(new URL('@bjorn3/browser_wasi_shim/dist/index.js', modules));
  const bytes = Buffer.from(program, 'base64');
  if (bytes.length > programBytes) return { status: 'artifact-limit' };
  const module = await WebAssembly.compile(bytes);
  const names = WebAssembly.Module.imports(module);
  if (names.some(item => item.module !== protocol || item.kind !== 'function' || !allowedImports.has(item.name)))
    return { status: 'capability-denied' };

  const streams = [[], []];
  let read = 0;
  let written = 0;
  const source = Buffer.from(input);
  class Stream extends Fd {
    constructor(fd) {
      super();
      this.fd = fd;
    }
    fd_fdstat_get() {
      const fdstat = new wasi.Fdstat(wasi.FILETYPE_CHARACTER_DEVICE, 0);
      fdstat.fs_rights_base = BigInt(this.fd ? wasi.RIGHTS_FD_WRITE : wasi.RIGHTS_FD_READ);
      return { ret: wasi.ERRNO_SUCCESS, fdstat };
    }
    fd_read(size) {
      if (this.fd) return super.fd_read(size);
      const data = source.subarray(read, read + size);
      read += data.length;
      return { ret: wasi.ERRNO_SUCCESS, data };
    }
    fd_write(data) {
      if (!this.fd) return super.fd_write(data);
      if (!data.length) return { ret: wasi.ERRNO_SUCCESS, nwritten: 0 };
      written += data.length;
      if (written > outputBytes) throw outputLimit;
      streams[this.fd - 1].push(data);
      return { ret: wasi.ERRNO_SUCCESS, nwritten: data.length };
    }
  }
  const host = new WASI(['main.wasm'], [], [0, 1, 2].map(fd => new Stream(fd)), { debug: false });
  const imports = Object.fromEntries(names.map(({ name }) => [name, host.wasiImport[name]]));
  try {
    const instance = await WebAssembly.instantiate(module, { [protocol]: imports });
    const exitCode = host.start(instance);
    return {
      status: 'ran', exitCode, stdout: Buffer.concat(streams[0]).toString(), stderr: Buffer.concat(streams[1]).toString()
    };
  } catch (error) {
    return { status: error === outputLimit ? 'output-limit' : 'program-fault' };
  }
}

try {
  // A regression to an ambient fetch or host-library access must fail in this probe.
  globalThis.fetch = () => { throw new Error('no network'); };
  if (!process.permission || process.permission.has('fs.write') ||
      process.permission.has('child') || process.permission.has('worker') ||
      Object.hasOwn(process.env, 'LUP_SYNTHETIC_KEY')) throw new Error('host restrictions missing');
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 384 * 1024) throw new Error('input exceeds bound');
    chunks.push(chunk);
  }
  const { mode, code, program, input, canary } = JSON.parse(Buffer.concat(chunks));
  if (process.permission.has('fs.read', canary)) throw new Error('host canary is readable by worker');
  const pages = Number(process.argv[2]);
  try {
    new WebAssembly.Memory({ initial: pages + 1 });
    throw new Error('V8 memory cap missing');
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  if (mode !== 'compile' && mode !== 'run') throw new Error('unknown probe phase');
  const result = mode === 'compile' ? await compile(code) : await run(program, input);
  process.stdout.write(JSON.stringify(result));
} catch {
  process.stdout.write(JSON.stringify({ status: 'backend-fault' }));
}
