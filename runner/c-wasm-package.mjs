import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compilerPackage, modulesDir, stageBundle, verifyBundle } from './c-wasm-bundle.mjs';

const launcherName = 'l-up-wasm-job.exe';
const pinName = 'l-up-wasm-job.pin.json';
const runnerFiles = ['c-wasm-bundle.mjs', 'c-wasm-package.mjs', 'c-wasm-runner.mjs', 'c-wasm-worker.mjs'];

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function verifyLauncher(launcherPath, expected) {
  const stat = lstatSync(launcherPath);
  if (!stat.isFile() || stat.size !== expected.bytes)
    throw new Error('C WASM launcher integrity mismatch');
  const bytes = readFileSync(launcherPath);
  if (bytes.length !== expected.bytes || digest(bytes) !== expected.sha256)
    throw new Error('C WASM launcher integrity mismatch');
}

export function candidatePaths(destination) {
  const runner = join(destination, 'runner');
  return {
    destination, runner, bundle: join(runner, 'c-wasm'), launcher: join(runner, launcherName),
    pinPath: join(runner, pinName)
  };
}

export function readLauncherPin(pinPath) {
  const stat = lstatSync(pinPath);
  if (!stat.isFile() || stat.size > 256) throw new Error('Invalid C WASM launcher receipt');
  const pin = JSON.parse(readFileSync(pinPath, 'utf8'));
  if (!Number.isSafeInteger(pin?.bytes) || pin.bytes < 1 || pin.bytes > 1024 * 1024 ||
      typeof pin.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(pin.sha256))
    throw new Error('Invalid C WASM launcher receipt');
  return pin;
}

export function packageCandidate({ sourceModules, launcherPath, sourceRunner, destination }) {
  const paths = candidatePaths(destination);
  const { runner, bundle, launcher, pinPath } = paths;
  mkdirSync(destination);
  mkdirSync(runner);
  stageBundle(sourceModules, bundle);
  for (const file of runnerFiles) copyFileSync(join(sourceRunner, file), join(runner, file));
  copyFileSync(launcherPath, launcher);
  const bytes = readFileSync(launcher);
  const pin = { bytes: bytes.length, sha256: digest(bytes) };
  writeFileSync(pinPath, `${JSON.stringify(pin)}\n`, { flag: 'wx' });
  verifyBundle(bundle);
  verifyLauncher(launcher, readLauncherPin(pinPath));
  if (!readFileSync(join(bundle, modulesDir, compilerPackage, 'package.json')).length)
    throw new Error('C WASM compiler package is empty');
  return paths;
}
