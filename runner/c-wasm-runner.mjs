import { spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { bundleCode, modulesDir, profile, profileFile, verifyBundle, wasiPackage } from './c-wasm-bundle.mjs';
import { candidatePaths, readLauncherPin, verifyLauncher } from './c-wasm-package.mjs';

const workerPath = fileURLToPath(new URL('./c-wasm-worker.mjs', import.meta.url));
const readyLine = 'compile-ready\n';

function failure(status) {
  return Promise.resolve({ status });
}

function available({ bundleRoot, launcherPath, pinPath, worker }) {
  try {
    if (!lstatSync(worker).isFile()) return false;
    verifyLauncher(launcherPath, readLauncherPin(pinPath));
    verifyBundle(bundleRoot);
    return true;
  } catch {
    return false;
  }
}

function createWorker({ bundleRoot, launcherPath, pinPath, worker, task, pages, milliseconds, compileMilliseconds }) {
  if (!available({ bundleRoot, launcherPath, pinPath, worker })) return failure('backend-fault');
  return new Promise(resolve => {
    const modules = join(bundleRoot, modulesDir);
    const readable = task.mode === 'compile' ? modules : join(modules, wasiPackage);
    const args = [
      '--permission', `--allow-fs-read=${worker}`, `--allow-fs-read=${readable}`,
      `--allow-fs-read=${fileURLToPath(bundleCode)}`, `--allow-fs-read=${join(bundleRoot, profileFile)}`,
      `--max-old-space-size=${profile.limits.heapMiB}`, `--wasm-max-mem-pages=${pages}`,
      worker, bundleRoot, String(pages)
    ];
    const child = spawn(launcherPath, [String(milliseconds), process.execPath, ...args], {
        cwd: tmpdir(),
        env: { SystemRoot: process.env.SystemRoot, SystemDrive: process.env.SystemDrive },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore']
      });
    const chunks = [];
    let size = 0;
    let failureStatus;
    let ready = false;
    const stop = status => {
      failureStatus ??= status;
      child.kill();
    };
    let timer = setTimeout(() => stop('timeout'), milliseconds + 1500);
    child.stdin.on('error', () => {});
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > profile.limits.protocolBytes) {
        stop('protocol-limit');
        return;
      }
      chunks.push(chunk);
      if (!ready && task.mode === 'compile' && size >= readyLine.length) {
        ready = Buffer.concat(chunks).subarray(0, readyLine.length).toString() === readyLine;
        if (ready && compileMilliseconds !== undefined) {
          clearTimeout(timer);
          timer = setTimeout(() => stop('compile-timeout'), compileMilliseconds);
        }
      }
    });
    child.on('error', () => { failureStatus ??= 'backend-fault'; });
    child.on('close', code => {
      clearTimeout(timer);
      if (!failureStatus && code === 75) return resolve({ status: 'busy' });
      if (!failureStatus && code === 124) return resolve({ status: 'timeout' });
      if (failureStatus || code !== 0) return resolve({ status: failureStatus ?? 'backend-fault' });
      try {
        resolve(JSON.parse(Buffer.concat(chunks).subarray(ready ? readyLine.length : 0)));
      } catch {
        resolve({ status: 'backend-fault' });
      }
    });
    child.stdin.end(JSON.stringify(task));
  });
}

export function createCWasmRunner({ bundleRoot, launcherPath, pinPath, worker = workerPath } = {}) {
  let active = false;
  let pending;
  async function perform(task, options = {}) {
    active = true;
    try {
      return await createWorker({
        bundleRoot, launcherPath, pinPath, worker, task,
        pages: options.pages ?? profile[task.mode].pages,
        milliseconds: options.milliseconds ?? profile[task.mode].milliseconds,
        compileMilliseconds: options.compileMilliseconds
      });
    } finally {
      const next = pending;
      pending = undefined;
      active = false;
      next?.();
    }
  }
  function enqueue(task, options) {
    if (!active) return perform(task, options);
    if (pending) return failure('busy');
    return new Promise((resolve, reject) => {
      pending = () => perform(task, options).then(resolve, reject);
    });
  }
  return {
    available() {
      return available({ bundleRoot, launcherPath, pinPath, worker });
    },
    compile(code, options) {
      return enqueue({ mode: 'compile', code }, options);
    },
    run(program, input = '', options) {
      return enqueue({ mode: 'run', program, input }, options);
    }
  };
}

export function openCWasmCandidate(destination) {
  const paths = candidatePaths(destination);
  return createCWasmRunner({
    bundleRoot: paths.bundle, launcherPath: paths.launcher, pinPath: paths.pinPath,
    worker: join(paths.runner, 'c-wasm-worker.mjs')
  });
}
