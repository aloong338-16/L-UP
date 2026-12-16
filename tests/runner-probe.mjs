import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { release, tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

// Standalone acceptance probe; never imported by the web service.
const docker = 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe';
const endpoint = 'npipe:////./pipe/docker_engine';
const MiB = 1024 * 1024;
const maxOutput = 16 * 1024;
const limit = 128 * MiB;
const cases = ['boundary', 'memory', 'timeout', 'output'];
let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { interrupted = true; });
const launcher = `
  test "$(id -u)" = 65534
  test -z "\${LUP_PROBE_HOST_KEY+x}"
  test ! -S /var/run/docker.sock
  test "$(ls /sys/class/net)" = lo
  test "$(cat /sys/fs/cgroup/memory.max)" = 134217728
  test "$(cat /sys/fs/cgroup/memory.swap.max)" = 0
  test "$(cat /sys/fs/cgroup/pids.max)" = 32
  test "$(cat /sys/fs/cgroup/cpu.max)" = '100000 100000'
  grep -Eq '^CapEff:[[:space:]]+0+$' /proc/self/status
  grep -Eq '^NoNewPrivs:[[:space:]]+1$' /proc/self/status
  grep -Eq '^Seccomp:[[:space:]]+2$' /proc/self/status
  awk '$5 == "/" && $6 ~ /^ro(,|$)/ { found=1 } END { exit !found }' /proc/self/mountinfo
  for path in "\${@:3}"; do test ! -e "$path"; done
  printf '%s\\n' "$1" > /tmp/probe.c
  /usr/local/bin/gcc -std=c17 -Wall -Wextra -Werror /tmp/probe.c -o /tmp/probe
  shift
  exec /tmp/probe "$@"
`;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function call(file, args, { env, ms = 10000, bytes = 256 * 1024 } = {}) {
  return new Promise(resolve => {
    const child = spawn(file, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    let size = 0;
    let stopped;
    const stop = reason => {
      if (stopped) return;
      stopped = reason;
      child.kill();
    };
    const timer = setTimeout(() => stop('timeout'), ms);
    const read = (chunk, stdout) => {
      const remaining = Math.max(0, bytes - size);
      if (stdout && remaining) out.push(chunk.subarray(0, remaining));
      size += chunk.length;
      if (size > bytes) stop('output');
    };
    child.stdout.on('data', chunk => read(chunk, true));
    child.stderr.on('data', chunk => read(chunk, false));
    child.on('error', () => { stopped ??= 'unavailable'; });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, stopped, out: Buffer.concat(out).toString('utf8') });
    });
  });
}

async function main() {
  const [flag, image, ...extra] = process.argv.slice(2);
  check(flag === '--hyper-v-checked' && /^sha256:[a-f0-9]{64}$/.test(image ?? '') && !extra.length,
    '须按手验文档确认 Hyper-V 和文件共享设置，再传入已预载的可信镜像 ID。');
  check(process.platform === 'win32' && process.arch === 'x64' && release().split('.')[2] === '26200',
    '当前设备不符合候选目标 Windows 11 Pro 25H2 x64。');
  const { SystemRoot } = process.env;
  const env = { SystemRoot, SystemDrive: process.env.SystemDrive };
  const edition = await call(join(SystemRoot, 'System32', 'reg.exe'), ['query',
    'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', '/v', 'EditionID'], { env });
  check(edition.code === 0 && !edition.stopped && /\bREG_SZ\s+Professional\s*$/m.test(edition.out),
    '当前设备不是候选目标的 Windows 11 Pro。');
  check(existsSync(docker), '标准位置未找到 Docker Desktop；未安装或启动任何组件。');

  const temp = realpathSync(tmpdir());
  const dir = mkdtempSync(join(temp, 'l-up-probe-'));
  const key = randomUUID();
  const namePrefix = `l-up-probe-${randomUUID()}`;
  try {
    const file = join(dir, 'synthetic-library.sqlite');
    writeFileSync(file, key, { flag: 'wx' });
    const [, drive, path] = /^([A-Z]):(\/.*)$/i.exec(file.replaceAll('\\', '/')) ?? [];
    check(drive, '探针需要本地磁盘上的临时目录。');
    const guestPaths = ['/run/desktop/mnt/host', '/host_mnt', '/mnt', '']
      .map(root => `${root}/${drive.toLowerCase()}${path}`);
    const source = guestPaths.map(item => `#if __has_include(${JSON.stringify(item)})\n#error host canary visible\n#endif\n`)
      .join('') + readFileSync(new URL('./fixtures/runner-probe.c', import.meta.url), 'utf8');
    const config = join(dir, 'empty-docker-config');
    const cli = (args, options) => call(docker, ['--config', config, '--host', endpoint, ...args], {
      env: { ...env, LUP_PROBE_HOST_KEY: key }, ...options
    });
    async function json(args, message) {
      const result = await cli(args);
      check(result.code === 0 && !result.stopped, message);
      try { return JSON.parse(result.out); } catch { throw new Error(message); }
    }
    const info = await json(['info', '--format', '{{json .}}'], '本机 Docker Desktop 后端不可用。');
    check(info.OSType === 'linux' && info.OperatingSystem === 'Docker Desktop' &&
      info.CgroupVersion === '2' && info.SecurityOptions?.includes('name=seccomp,profile=builtin'),
    '后端不是符合要求的 Docker Desktop Linux/cgroup v2 配置。');
    const [local] = await json(['image', 'inspect', image], '本机找不到指定镜像；未尝试拉取。');
    check(local.Id === image && local.Os === 'linux' && local.Architecture === 'amd64' &&
      !Object.keys(local.Config.Volumes ?? {}).length &&
      local.RepoDigests?.some(ref => /^(?:docker\.io\/library\/)?gcc@sha256:[a-f0-9]{64}$/.test(ref)),
    '需要已核验来源、无内置卷的 Docker Official Image gcc（linux/amd64）。');

    console.log(`候选环境：Engine ${info.ServerVersion}，镜像 ${image}`);
    for (const mode of cases) {
      check(!interrupted, '探针已中断。');
      const name = `${namePrefix}-${mode}`;
      try {
        const created = await cli(['container', 'create', '--name', name, '--pull=never',
          '--network=none', '--ipc=private', '--cgroupns=private', '--read-only', '--user=65534:65534',
          '--cap-drop=ALL', '--security-opt=no-new-privileges', '--no-healthcheck', '--restart=no', '--workdir=/tmp',
          '--memory=128m', '--memory-swap=128m', '--pids-limit=32', '--cpu-period=100000',
          '--cpu-quota=100000', '--tmpfs=/tmp:rw,exec,nosuid,nodev,size=8m',
          '--shm-size=4m', '--ulimit=core=0:0', '--log-driver=none',
          '--entrypoint=/usr/bin/env', image, '-i', 'PATH=/usr/local/bin:/usr/bin:/bin',
          'HOME=/tmp', 'TMPDIR=/tmp', 'LANG=C', '/usr/bin/timeout', '-k', '1s', '15s',
          '/bin/bash', '-ec', launcher, 'probe', source, mode, ...guestPaths]);
        check(created.code === 0 && !created.stopped && /^[a-f0-9]{64}$/.test(created.out.trim()),
          `${mode}：创建探针容器失败。`);
        const inspect = () => json(['container', 'inspect', name], `${mode}：无法核对容器。`);
        const [job] = await inspect();
        const host = job.HostConfig;
        check(job.Image === image && !job.State.Running && job.Config.User === '65534:65534' &&
          job.Mounts.every(m => m.Type === 'tmpfs' && m.Destination === '/tmp') &&
          [host.Binds, host.VolumesFrom, host.Devices, host.DeviceRequests].every(v => !v?.length) &&
          !job.Config.Env.some(v => v.includes(key) || v.startsWith('LUP_PROBE_HOST_KEY=')) &&
          host.NetworkMode === 'none' && !host.PublishAllPorts && !Object.keys(host.PortBindings ?? {}).length &&
          host.ReadonlyRootfs && !host.Privileged && host.PidMode === '' && host.CgroupnsMode === 'private' &&
          host.IpcMode === 'private' && host.CapDrop?.includes('ALL') && !host.CapAdd?.length &&
          host.RestartPolicy.Name === 'no' && job.Config.WorkingDir === '/tmp' &&
          host.Memory === limit && host.MemorySwap === limit && host.PidsLimit === 32 &&
          host.CpuPeriod === 100000 && host.CpuQuota === 100000 && host.LogConfig.Type === 'none',
        `${mode}：配置与隔离规则不符，未启动探针。`);

        check(!interrupted, '探针已中断。');
        const run = await cli(['container', 'start', '--attach', name], {
          ms: mode === 'timeout' ? 5000 : 10000, bytes: maxOutput
        });
        const saw = marker => run.out.split(/\r?\n/).includes(marker);
        if (mode === 'boundary') {
          check(!run.stopped && run.code === 0 && saw('boundary-ok'), '文件、密钥、断网或资源配置探针未通过。');
        } else if (mode === 'memory') {
          const [{ State }] = await inspect();
          check(!run.stopped && saw('memory-ready') && State.OOMKilled && State.ExitCode === 137,
            '未观察到超过内存上限后的容器 OOM 回收。');
        } else {
          check(run.stopped === mode && saw(`${mode}-ready`),
            `${mode}：未观察到有效的限额触发。`);
        }
      } finally {
        // Killing the attach client does not stop the workload; remove it on the engine too.
        await cli(['container', 'rm', '--force', name]);
        const remaining = await cli(['container', 'ls', '--all', '--filter', `name=${name}`, '--format', '{{.Names}}']);
        check(remaining.code === 0 && !remaining.stopped && remaining.out.trim() === '',
          `未能确认清理：${name}。请在本机 Docker Desktop 确认该探针容器已移除。`);
      }
      console.log(`${mode}: PASS（容器已移除）`);
    }
    check(!interrupted, '探针已中断。');
    check(readFileSync(file, 'utf8') === key, '宿主合成文件被改动。');
  } finally {
    const subdir = relative(temp, realpathSync(dir));
    check(/^l-up-probe-[^\\/]+$/.test(subdir) && !subdir.includes(sep), '临时目录不在预期位置，未清理。');
    rmSync(dir, { recursive: true });
    check(!existsSync(dir), '探针临时目录未清理。');
  }
}

try {
  await main();
  console.log('合成探针通过；这不授予网页运行许可。');
} catch (error) {
  console.error(`M09b 未通过，网页保持禁用：${error.message}`);
  process.exitCode = 1;
}
