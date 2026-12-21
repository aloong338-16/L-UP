import { codeDraftError } from './public/code-draft.js';
import { codeSnapshot, fields, Problem } from './library.mjs';

const normalize = value => value.replace(/\r\n/g, '\n');
const limited = new Set(['capability-denied', 'output-limit', 'timeout', 'program-fault']);
const output = (kind, result) => result.reason ? { kind, reason: result.reason } :
  { kind, stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };

function checkInput(value) {
  if (typeof value !== 'string' || !value.isWellFormed() ||
      value.includes('\0') || Buffer.byteLength(value) > 16 * 1024)
    throw new Problem(400, '程序输入须为不超过 16 KiB 的有效文本');
}

export function createCodePractice(runner) {
  let active = false;
  const unavailable = () => new Problem(503, '隔离运行不可用，草稿仍可编辑和保存');
  const supported = () => runner?.languages ?? ['c'];
  const available = () => Boolean(runner?.available());
  const languages = () => available() ? supported() : [];
  function checked(result) {
    if (result?.status === 'busy') throw new Problem(429, '运行器正忙，请稍后重试');
    return result;
  }
  async function executeSource(language, code, signal, verify, action) {
    if (active) throw new Problem(429, '运行器正忙，请稍后重试');
    if (!languages().includes(language)) throw unavailable();
    active = true;
    try {
      const check = () => {
        if (signal.aborted) throw new Problem(409, '本次运行已取消');
        verify?.();
      };
      check();
      if (language === 'python') {
        return await action(async input => {
          check();
          const result = checked(await runner.runPython(code, input));
          check();
          return executionResult(result);
        });
      }
      const compiled = checked(await runner.compile(code, { language }));
      check();
      if (compiled?.status === 'compile-error' && typeof compiled.diagnostics === 'string')
        return { kind: 'compile-error', diagnostics: compiled.diagnostics };
      if (['timeout', 'output-limit', 'artifact-limit'].includes(compiled?.status))
        return { kind: 'compile-limit', reason: compiled.status };
      if (compiled?.status !== 'compiled' || typeof compiled.program !== 'string') throw unavailable();
      const run = async input => {
        check();
        const result = checked(await runner.run(compiled.program, input));
        check();
        return executionResult(result);
      };
      return await action(run);
    } finally {
      active = false;
    }
  }
  function executionResult(result) {
    if (limited.has(result?.status)) return { reason: result.status };
    if (result?.status !== 'ran' || !Number.isInteger(result.exitCode) ||
        typeof result.stdout !== 'string' || typeof result.stderr !== 'string') throw unavailable();
    return result;
  }
  return {
    languages,
    study(data) {
      if (!data.lessons.some(({ exercise }) => exercise?.type === 'code')) return data;
      const enabled = languages();
      return { ...data, codeAvailable: enabled.includes('c'), codeLanguages: enabled };
    },
    async execute(db, version, question, action, body, signal) {
      if (!runner) throw unavailable();
      fields(body, '编程运行', ['published', 'revision',
        ...(action === 'sample' ? ['sample'] : action === 'run' ? ['input'] : [])]);
      const { published, revision, sample, input } = body;
      if (!Number.isSafeInteger(published) || !Number.isSafeInteger(revision) || revision < 1)
        throw new Problem(400, '请先保存当前代码草稿');
      const snapshot = () => codeSnapshot(db, version, question, published, revision, action !== 'run');
      const { code, language, cases } = snapshot();
      if (action === 'sample' && (!Number.isInteger(sample) || sample < 0 || sample >= cases.samples.length))
        throw new Problem(400, '请选择已有的公开样例');
      if (action === 'run') checkInput(input);
      return executeSource(language, code, signal, snapshot, async run => {
        if (action === 'run') return output('run', await run(input));
        if (action === 'sample') return output('sample', await run(cases.samples[sample].input));
        for (const item of [...cases.samples, ...cases.hidden]) {
          const result = await run(item.input);
          if (result.reason || result.exitCode !== 0 || normalize(result.stdout) !== normalize(item.output))
            return { kind: 'judge', passed: false };
        }
        return { kind: 'judge', passed: true };
      });
    },
    async executeFree(body, signal) {
      fields(body, '代码运行', ['language', 'code', 'input']);
      if (!['c', 'cpp', 'python'].includes(body.language)) throw new Problem(400, '未知编程语言');
      if (!supported().includes(body.language)) throw unavailable();
      const error = codeDraftError(body.code);
      if (error) throw new Problem(400, error);
      if (!body.code.trim()) throw new Problem(400, '请先输入非空代码');
      checkInput(body.input);
      return executeSource(body.language, body.code, signal, null, async run => output('run', await run(body.input)));
    }
  };
}
