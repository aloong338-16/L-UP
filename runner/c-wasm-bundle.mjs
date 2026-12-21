import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const profileFile = 'runner-profile.json';
export const modulesDir = 'node_modules';
export const compilerPackage = '@live-codes/clang-wasm';
export const wasiPackage = '@bjorn3/browser_wasi_shim';
export const bundleCode = new URL(import.meta.url);
export const pythonFile = 'micropython-wasi.wasm';

export function readPythonAsset(path) {
  const bytes = readSized(path, 370907);
  if (hash(bytes) !== '1c054a4d21d4a6589bc568821ebf562889988ddaaf8a17a2e2985a56cf228051')
    throw mismatch();
  return bytes;
}

// The trusted app pins this profile; the copy in the bundle cannot authorize new settings.
export const profile = {
  schema: 1,
  target: { platform: 'win32', arch: 'x64', node: '24.16.0' },
  compile: {
    pages: 4096, milliseconds: 12000, args: ['-std=c17', '-O0', '-ferror-limit', '10'],
    assetBytes: 96 * 1024 * 1024
  },
  run: {
    pages: 512, milliseconds: 2000,
    imports: [
      'args_get', 'args_sizes_get', 'environ_get', 'environ_sizes_get', 'proc_exit',
      'fd_close', 'fd_fdstat_get', 'fd_fdstat_set_flags', 'fd_filestat_get',
      'fd_read', 'fd_write', 'fd_seek', 'fd_prestat_get', 'fd_prestat_dir_name', 'path_open',
      'clock_time_get', 'clock_res_get', 'random_get'
    ]
  },
  limits: { heapMiB: 128, outputBytes: 16384, programBytes: 262144, protocolBytes: 393216 },
  // Each receipt covers relative paths, entry types, sizes, and file hashes, including package.json.
  packages: [
    [wasiPackage, 28, 114555, 'db16248f96fe590c3045d127f14c2333a00e82bd012d59fe6288c17958a32a93'],
    [compilerPackage, 37, 29951604, '025a2d7a71f39ca2260ee75dfa1d8cb768f4230232a27f65f44c4d89094b0ccd'],
    ['@wasm-idle/core', 119, 1598568, '2209b445a0471344444ea32237c8cd3efd506d7faa1b426c9f270f486a70b7cd'],
    ['@wasm-idle/llvm-core', 155, 1324921, 'f183765100f55f6e9d596a5cea86b4ee3d1691058ce0a35d2546f61cacd3ba95'],
    ['fflate', 20, 796742, '801b97c7f6379773def172dbce26fe1ef9711d0489d769806023275c05c13b6c']
  ],
  assets: [
    ['runtime-manifest.v1.json', 876, '1420808d0391ff2d8a2fdf2a9f6bbce8f728e06b1ed1651029ed80b226101444'],
    ['bin/memfs.wasm.gz', 38702, 'cbca9e27ceafbca840603a39fc71e4f83bfb085237c8eab84fd0401ac76806c7'],
    ['bin/clang.wasm.gz', 15721977, 'b1174438d9a67b7ff11e623541b9a0572c024a9e798084b9b021dd9da2da0874'],
    ['bin/lld.wasm.gz', 7837837, 'f842a9b5df3c6d326f0260bfd313c11c2e22bc8b8ae0387deede9a4af55779cd'],
    ['bin/sysroot.tar.gz', 5401380, '195e8083bace1baf86014f134a210db354cd77825988eaac7d262161cf496c4f']
  ]
};

const profileBytes = Buffer.from(`${JSON.stringify(profile)}\n`);
const hash = data => createHash('sha256').update(data).digest('hex');
const mismatch = () => new Error('C WASM bundle integrity mismatch');

function list(path) {
  if (!lstatSync(path).isDirectory()) throw mismatch();
  return readdirSync(path).sort();
}

function exactEntries(path, expected) {
  if (JSON.stringify(list(path)) !== JSON.stringify([...expected].sort())) throw mismatch();
}

function readSized(path, size) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size !== size) throw mismatch();
  const bytes = readFileSync(path);
  if (bytes.length !== size) throw mismatch();
  return bytes;
}

function inspectPackage(root, [name, entryLimit, byteLimit, digest], destination) {
  const entries = [];
  let size = 0;
  function visit(directory, prefix, out) {
    if (out) mkdirSync(out);
    for (const entry of list(directory)) {
      if (entries.length >= entryLimit) throw mismatch();
      const path = join(directory, entry);
      const relative = prefix + entry;
      const target = out && join(out, entry);
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        entries.push([`${relative}/`]);
        visit(path, `${relative}/`, target);
      } else {
        if (!stat.isFile() || size + stat.size > byteLimit) throw mismatch();
        const bytes = readSized(path, stat.size);
        size += bytes.length;
        entries.push([relative, bytes.length, hash(bytes)]);
        if (target) writeFileSync(target, bytes, { flag: 'wx' });
      }
    }
  }
  visit(join(root, name), '', destination && join(destination, name));
  if (entries.length !== entryLimit || size !== byteLimit || hash(JSON.stringify(entries)) !== digest)
    throw mismatch();
}

const scopes = new Map();
for (const [name] of profile.packages) {
  const [scope, path] = name.split('/');
  if (!scopes.has(scope)) scopes.set(scope, []);
  if (path) scopes.get(scope).push(path);
}

export function verifyProfile(root) {
  const { platform, arch, node } = profile.target;
  if (platform !== process.platform || arch !== process.arch || node !== process.versions.node)
    throw new Error('C WASM bundle has not been verified on this runtime');
  if (!readSized(join(root, profileFile), profileBytes.length).equals(profileBytes)) throw mismatch();
}

export function readCompilerAsset(root, name) {
  const pin = profile.assets.find(([path]) => path === name);
  if (!pin) throw mismatch();
  const [, size, digest] = pin;
  const bytes = readSized(join(root, modulesDir, compilerPackage, 'assets', name), size);
  if (hash(bytes) !== digest) throw mismatch();
  return bytes;
}

export function verifyBundle(root) {
  exactEntries(root, [profileFile, modulesDir]);
  verifyProfile(root);
  const modules = join(root, modulesDir);
  exactEntries(modules, scopes.keys());
  for (const [scope, paths] of scopes) if (paths.length) exactEntries(join(modules, scope), paths);
  for (const receipt of profile.packages) inspectPackage(modules, receipt);
}

// Only a fresh development staging directory is accepted, never an in-place install.
export function stageBundle(sourceModules, destination) {
  if (!lstatSync(sourceModules).isDirectory()) throw mismatch();
  mkdirSync(destination);
  const modules = join(destination, modulesDir);
  mkdirSync(modules);
  for (const [scope, paths] of scopes) {
    if (!paths.length) continue;
    if (!lstatSync(join(sourceModules, scope)).isDirectory()) throw mismatch();
    mkdirSync(join(modules, scope));
  }
  for (const receipt of profile.packages) inspectPackage(sourceModules, receipt, modules);
  writeFileSync(join(destination, profileFile), profileBytes, { flag: 'wx' });
  verifyBundle(destination);
}
