export const subject = { topic: '分数入门', depth: '入门' };
export const profiles = [
  {
    needs: { goal: '会用分数做配料换算', experience: '还没有学过分数', time: '每次 15 分钟', conditions: '只有纸和笔' },
    answers: [1, -1, -1]
  },
  {
    needs: { goal: '会用分数做配料换算', experience: '会用等值分数和通分做计算', time: '每次 15 分钟', conditions: '只有纸和笔' },
    answers: [0, 1, 2]
  }
];

export const sampleDiagnosis = {
  questions: [
    { skill: '整体与等份', prompt: '哪一种分法可以直接用份数表示分数？',
      options: ['每份一样大', '每份大小不同', '只要切成两份'], answer: 0, answerText: '每份一样大' },
    { skill: '等值分数', prompt: '哪一个分数等于 1/2？',
      options: ['1/4', '2/4', '3/4'], answer: 1, answerText: '2/4' },
    { skill: '配料换算', prompt: '半份配方需要 1/4 杯水。全份需要多少水？',
      options: ['1/8 杯', '1/4 杯', '1/2 杯'], answer: 2, answerText: '1/2 杯' }
  ]
};

export const firstChapters = ['认识整体与等份', '配料比例与分数换算'];
