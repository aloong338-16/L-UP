import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Problem } from './library.mjs';

// Only fixed commands reach the command line. Both the payload and its binding
// to the selected recipient travel over a private pipe, never via argv or env.
function dpapi(operation, binding, bytes) {
  const shell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $scope = [Convert]::FromBase64String([Console]::ReadLine())
    $data = [Convert]::FromBase64String([Console]::ReadLine())
    $result = [System.Security.Cryptography.ProtectedData]::${operation}($data,$scope,'CurrentUser')
    [Console]::Write([Convert]::ToBase64String($result))`;
  return new Promise((resolve, reject) => {
    const child = execFile(shell, ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 5000 }, (error, stdout) => {
        if (error || !stdout) return reject(new Problem(503, 'Windows 凭据保护不可用，请检查用户账户或改用进程暂存'));
        resolve(Buffer.from(stdout, 'base64'));
      });
    child.stdin.on('error', () => {});
    child.stdin.end(`${Buffer.from(binding).toString('base64')}\n${bytes.toString('base64')}\n`);
  });
}

const binding = ({ role, provider, endpoint }) => JSON.stringify([role, provider, endpoint]);

export function createVault(windows = process.platform === 'win32') {
  const memory = new Map();
  return {
    windows,
    available(row) {
      return row.protected ? windows : memory.has(row.reference);
    },
    async seal(row, key, persist) {
      if (persist && !windows) throw new Problem(400, '当前环境仅支持进程暂存');
      const reference = randomUUID();
      const encrypted = persist ? await dpapi('Protect', binding(row), Buffer.from(key)) : null;
      return { reference, encrypted };
    },
    remember(reference, key) { memory.set(reference, key); },
    forget(reference) { memory.delete(reference); },
    async open(row) {
      if (row.protected && windows) {
        return (await dpapi('Unprotect', binding(row), Buffer.from(row.protected))).toString();
      }
      const key = memory.get(row.reference);
      if (!key) throw new Problem(409, '密钥不可用，请重新填写并保存');
      return key;
    }
  };
}
