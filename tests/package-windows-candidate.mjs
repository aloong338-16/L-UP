import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, cpSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { profile, pythonFile, readPythonAsset } from '../runner/c-wasm-bundle.mjs';
import { packageCandidate } from '../runner/c-wasm-package.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { platform, arch, node } = profile.target;
assert.deepEqual([process.platform, process.arch, process.versions.node], [platform, arch, node]);
const tar = join(process.env.SystemRoot, 'System32', 'tar.exe');
const cmd = join(process.env.SystemRoot, 'System32', 'cmd.exe');
const npm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const build = join(root, 'build', 'runner');
const name = 'l-up-m09b-windows-x64';
const zipName = `${name}-portable.zip`;
const nodeArchive = 'node-v24.16.0-win-x64.zip';
// Pinned against the SHASUMS published on the Node.js v24.16.0 release page.
const nodeArchiveHash = 'edaca9bd58ec8e92037dac4e877d52f6b8f430b81c18b57e264b4e2fb111cd56';
// Blobs from micropython-wasm 0.1a2, with the same interpreter bytes as its wheel.
const pythonBlobs = 'https://api.github.com/repos/simonw/micropython-wasm/git/blobs/';
const pythonWasmBlob = '4144a543f9369eece650241452f6bbd4a4c5e6cd';
const pythonApacheBlob = '261eeb9e9f8b2b4b0d119366dda99c6fd7d35c64';
const pythonApacheHash = 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4';
const pythonLicense = 'https://api.github.com/repos/micropython/micropython/contents/LICENSE?ref=3f6d144cb8eeb8e8bd9fceab525c2e80fbf4b36b';
const pythonLicenseHash = '419137268636eb7d29b83c68e4f5f4494bcb172c24b18a122eb46312c4966940';
const base = realpathSync(tmpdir());
const temp = mkdtempSync(join(base, 'l-up-candidate-build-'));
const install = join(temp, 'clean dependency install');
const archive = join(temp, zipName);
const candidate = join(temp, name);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(?:npm_config_|node_options$|node_path$)/i.test(key)));
const appPackages = ['entities', 'lucide', 'parse5', 'pdfjs-dist'];
const probeFiles = [
  'windows-job-launcher-probe.mjs', 'offline-candidate-probe.mjs', 'verify-windows-candidate.mjs',
  'preview-code-practice.mjs'
];
const appFiles = [
  'ai.mjs', 'code-practice.mjs', 'external-policy.mjs', 'generation.mjs', 'learning-sync.mjs', 'library.mjs', 'server.mjs',
  'transfer.mjs', 'vault.mjs', 'web-text.mjs', 'web-transport.mjs', 'web.mjs'
];
const publicFiles = [
  'ai-endpoints.js', 'ai.js', 'app.js', 'code-draft.js', 'generation.js', 'index.html',
  'pdf-course.js', 'pdf-extract.js', 'pdf-scope.js', 'publisher.js', 'routes.js',
  'shared.js', 'style.css', 'transfer.js', 'web-course.js', 'web-scope.js', 'web.js'
];

function run(exe, args, cwd, timeout, childEnv = env, expected = 0) {
  const result = spawnSync(exe, args, { cwd, env: childEnv, timeout, windowsHide: true, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== expected) throw new Error(`${exe} exited with status ${result.status ?? result.signal}, expected ${expected}`);
}

async function stageRuntime() {
  const response = await fetch(`https://nodejs.org/dist/v${node}/${nodeArchive}`, {
    redirect: 'error', signal: AbortSignal.timeout(60000)
  });
  if (!response.ok) throw new Error(`Official Node.js archive download failed (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(createHash('sha256').update(bytes).digest('hex'), nodeArchiveHash, 'Official Node.js archive hash mismatch');
  const download = join(temp, nodeArchive);
  writeFileSync(download, bytes, { flag: 'wx' });
  const folder = nodeArchive.slice(0, -4);
  run(tar, ['-xf', download, '-C', temp, `${folder}/node.exe`, `${folder}/LICENSE`], temp, 30000);
  const runtime = join(candidate, 'runtime');
  mkdirSync(runtime);
  for (const file of ['node.exe', 'LICENSE']) copyFileSync(join(temp, folder, file), join(runtime, file));
}

async function stagePython() {
  async function download(url) {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(25000) });
    if (!response.ok) throw new Error(`MicroPython build download failed (${response.status})`);
    const { content, encoding } = await response.json();
    assert.equal(encoding, 'base64');
    return Buffer.from(content, 'base64');
  }
  const [interpreter, apache, mit] = await Promise.all([
    download(pythonBlobs + pythonWasmBlob), download(pythonBlobs + pythonApacheBlob), download(pythonLicense)
  ]);
  const wasm = join(candidate, 'runner', pythonFile);
  writeFileSync(wasm, interpreter, { flag: 'wx' });
  readPythonAsset(wasm);
  assert.equal(createHash('sha256').update(apache).digest('hex'), pythonApacheHash);
  assert.equal(createHash('sha256').update(mit).digest('hex'), pythonLicenseHash);
  const notices = join(candidate, 'licenses');
  mkdirSync(notices);
  writeFileSync(join(notices, 'micropython-wasm-APACHE.txt'), apache, { flag: 'wx' });
  writeFileSync(join(notices, 'MicroPython-MIT.txt'), mit, { flag: 'wx' });
}

try {
  mkdirSync(install);
  for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(root, file), join(install, file));
  run(process.execPath, [npm, 'ci', '--ignore-scripts', '--omit=dev', '--omit=optional', '--no-audit', '--no-fund',
    '--registry=https://registry.npmjs.org', '--fetch-retries=0', `--cache=${join(temp, 'npm-cache')}`,
    `--userconfig=${join(temp, 'user.npmrc')}`, `--globalconfig=${join(temp, 'global.npmrc')}`], install, 180000);
  console.log('PASS: npm ci installed locked packages in a new directory with a fresh npm cache');

  run(process.execPath, [join(root, 'tests', 'build-windows-job-launcher.mjs')], root, 30000);
  const modules = join(install, 'node_modules');
  packageCandidate({
    sourceModules: modules, launcherPath: join(build, 'l-up-wasm-job.exe'),
    sourceRunner: join(root, 'runner'), destination: candidate
  });
  writeFileSync(join(candidate, 'package.json'), `${JSON.stringify({ name, private: true, type: 'module' })}\n`,
    { flag: 'wx' });
  for (const file of appFiles) copyFileSync(join(root, file), join(candidate, file));
  cpSync(join(root, 'courses', 'embedded'), join(candidate, 'courses', 'embedded'), { recursive: true });
  copyFileSync(join(root, 'docs', 'M09B-CANDIDATE.md'), join(candidate, 'README.md'));
  for (const file of ['verify-candidate.cmd', 'preview-candidate.cmd', 'start-l-up.cmd'])
    copyFileSync(join(root, 'tests', file), join(candidate, file));
  for (const [folder, files] of [['public', publicFiles], ['tests', probeFiles], ['tests/fixtures', ['code-practice.json']]]) {
    mkdirSync(join(candidate, folder));
    for (const file of files) copyFileSync(join(root, folder, file), join(candidate, folder, file));
  }
  mkdirSync(join(candidate, 'node_modules'));
  for (const pkg of appPackages) cpSync(join(modules, pkg), join(candidate, 'node_modules', pkg), { recursive: true });
  await stageRuntime();
  await stagePython();

  run(tar, ['-a', '-cf', archive, '-C', temp, name], temp, 120000);
  const extract = join(temp, 'unpacked candidate');
  mkdirSync(extract);
  run(tar, ['-xf', archive, '-C', extract], temp, 120000);
  const unpacked = join(extract, name);
  const verify = ['/d', '/c', 'verify-candidate.cmd'];
  const executable = join(unpacked, 'runtime', 'node.exe');
  const saved = `${executable}.original`;
  renameSync(executable, saved);
  try {
    run(cmd, verify, unpacked, 5000, env, 2);
  } finally {
    renameSync(saved, executable);
  }
  const withoutSystemNode = Object.fromEntries(Object.entries(env).filter(([key]) => key.toLowerCase() !== 'path'));
  withoutSystemNode.Path = join(process.env.SystemRoot, 'System32');
  run(cmd, verify, unpacked, 180000, withoutSystemNode);

  const output = join(mkdtempSync(join(build, 'm09b-')), zipName);
  copyFileSync(archive, output);
  console.log(`Validated candidate: ${output} (${statSync(output).size} bytes)`);
} finally {
  assert.match(relative(base, realpathSync(temp)), /^l-up-candidate-build-[^\\/]+$/);
  rmSync(temp, { recursive: true });
}
