import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { modulesDir, profile, readCompilerAsset, verifyProfile, wasiPackage } from './c-wasm-bundle.mjs';

// This worker is deliberately disconnected from createApp and the learning library.
const [, , root, pageArgument] = process.argv;
const moduleFile = name => pathToFileURL(join(root, modulesDir, name));
const origin = new URL('https://l-up-compiler.invalid/');
const { outputBytes, programBytes, protocolBytes } = profile.limits;
const memoryBytes = profile.run.pages * 65536;
const outputLimit = new Error('output-limit');
const protocol = 'wasi_snapshot_preview1';
const allowedImports = new Set(profile.run.imports);
const asset = name => readCompilerAsset(root, name);

async function compile(code) {
  const { BrowserClangRuntime } = await import(moduleFile('@wasm-idle/llvm-core/dist/clang/src/index.js'));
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
    maxAssetBytes: profile.compile.assetBytes,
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
      fileName: 'main.c', language: 'C', compileArgs: [...profile.compile.args],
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
  const { WASI, Fd, wasi } = await import(moduleFile(`${wasiPackage}/dist/index.js`));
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
  globalThis.fetch = () => { throw new Error('no network'); };
  if (!process.permission || process.permission.has('fs.write') ||
      process.permission.has('child') || process.permission.has('worker') ||
      Object.hasOwn(process.env, 'LUP_SYNTHETIC_KEY')) throw new Error('host restrictions missing');
  verifyProfile(root);
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > protocolBytes) throw new Error('input exceeds bound');
    chunks.push(chunk);
  }
  const { mode, code, program, input, canary } = JSON.parse(Buffer.concat(chunks));
  if (process.permission.has('fs.read', canary)) throw new Error('host canary is readable by worker');
  if (mode !== 'compile' && mode !== 'run') throw new Error('unknown probe phase');
  const pages = Number(pageArgument);
  if (!Number.isInteger(pages) || pages < 1 || pages > profile[mode].pages) throw new Error('invalid memory cap');
  try {
    new WebAssembly.Memory({ initial: pages + 1 });
    throw new Error('V8 memory cap missing');
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  const result = mode === 'compile' ? await compile(code) : await run(program, input);
  process.stdout.write(JSON.stringify(result));
} catch {
  process.stdout.write(JSON.stringify({ status: 'backend-fault' }));
}
