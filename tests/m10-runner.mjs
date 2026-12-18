const hasMain = code => /\bmain\s*\([^)]*\)\s*\{[\s\S]*\}/.test(code);
const printsFour = code => /\b(?:printf|puts)\s*\([^;]*\b4\b/.test(code);

export const m10Runner = {
  available: () => true,
  async compile(code) {
    if (code.includes('broken') || !hasMain(code)) {
      return {
        status: 'compile-error',
        diagnostics: 'synthetic compiler error: expected a C main function'
      };
    }
    return { status: 'compiled', program: code };
  },
  async run(program) {
    const stdout = program.includes('wrong') || !printsFour(program) ? '0\n' : '4\n';
    return { status: 'ran', exitCode: 0, stdout, stderr: '' };
  }
};
