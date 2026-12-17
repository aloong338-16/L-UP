import { codeSnapshot, fields, Problem } from './library.mjs';

const normalize = value => value.replace(/\r\n/g, '\n');
const limited = new Set(['capability-denied', 'output-limit', 'timeout', 'program-fault']);

export function createCodePractice(runner) {
  let active = false;
  const unavailable = () => new Problem(503, '隔离运行不可用，草稿仍可编辑和保存');
  function checked(result) {
    if (result?.status === 'busy') throw new Problem(429, '运行器正忙，请稍后重试');
    return result;
  }
  function checkConnected(signal) {
    if (signal.aborted) throw new Problem(409, '本次运行已取消');
  }
  return {
    study(data) {
      return data.lessons.some(lesson => lesson.exercise?.samples) ?
        { ...data, codeAvailable: Boolean(runner?.available()) } : data;
    },
    async execute(db, version, question, action, body, signal) {
      if (!runner) throw unavailable();
      fields(body, 'C 运行', action === 'sample' ? ['published', 'revision', 'sample'] : ['published', 'revision']);
      const { published, revision, sample } = body;
      if (!Number.isSafeInteger(published) || !Number.isSafeInteger(revision) || revision < 1)
        throw new Problem(400, '请先保存当前代码草稿');
      const snapshot = () => codeSnapshot(db, version, question, published, revision);
      const { code, cases } = snapshot();
      if (action === 'sample' && (!Number.isInteger(sample) || sample < 0 || sample >= cases.samples.length))
        throw new Problem(400, '请选择已有的公开样例');
      if (active) throw new Problem(429, '运行器正忙，请稍后重试');
      active = true;
      try {
        checkConnected(signal);
        const checkedSnapshot = result => {
          checkConnected(signal);
          snapshot();
          return result;
        };
        const compiled = checked(await runner.compile(code));
        if (compiled?.status === 'compile-error' && typeof compiled.diagnostics === 'string')
          return checkedSnapshot({ kind: 'compile-error', diagnostics: compiled.diagnostics });
        if (['timeout', 'output-limit', 'artifact-limit'].includes(compiled?.status))
          return checkedSnapshot({ kind: 'compile-limit', reason: compiled.status });
        if (compiled?.status !== 'compiled' || typeof compiled.program !== 'string') throw unavailable();
        const run = async ({ input }) => {
          checkConnected(signal);
          snapshot();
          const result = checked(await runner.run(compiled.program, input));
          if (limited.has(result?.status)) return { reason: result.status };
          if (result?.status !== 'ran' || !Number.isInteger(result.exitCode) ||
              typeof result.stdout !== 'string' || typeof result.stderr !== 'string') throw unavailable();
          return result;
        };
        if (action === 'sample') {
          const result = await run(cases.samples[sample]);
          return checkedSnapshot(result.reason ? { kind: 'sample', reason: result.reason } : {
            kind: 'sample', stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode
          });
        }
        for (const item of [...cases.samples, ...cases.hidden]) {
          const result = await run(item);
          if (result.reason || result.exitCode !== 0 || normalize(result.stdout) !== normalize(item.output))
            return checkedSnapshot({ kind: 'judge', passed: false });
        }
        return checkedSnapshot({ kind: 'judge', passed: true });
      } finally {
        active = false;
      }
    }
  };
}
