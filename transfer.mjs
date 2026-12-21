import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  fields, insertCourses, Problem, publicationStamp, rule, stagesFor, transaction, validateCourse, validateStudyValue
} from './library.mjs';
import {
  advance, clockActor, compareAttempts, compareClocks, counterLimit, defaultValue, equalValue, eventId,
  joinClocks, legacyAttempt, legacyClock, legacyConsumedClock, readClocks, storeClocks, valuesOf, writerFor
} from './learning-sync.mjs';

const format = 'l-up-course';
const schema = 2;
const recordsFormat = 'l-up-learning-records';
const recordsSchema = 1;
export const packLimit = 32 * 1024 * 1024;
const hashText = /^[a-f0-9]{64}$/;
const empty = () => ({ progress: null, drafts: [], attempts: [], passes: [], clocks: {} });

function requireValid(ok, message) {
  if (!ok) throw new Problem(400, message);
}

// Inputs to the digest have already been validated against the pack schema.
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
}

const digest = value => createHash('sha256').update(JSON.stringify(ordered(value))).digest('hex');
const fingerprintFor = course => digest({ rule, course });
const time = value => Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000;

function readCourse(db, version) {
  const row = db.prepare(`SELECT v.id, v.course, v.title, v.category, v.symbol, v.lessons, p.source, p.published
    FROM course_version v JOIN publication p ON p.version=v.id WHERE v.id=?`).get(version);
  if (!row) return null;
  const { id, course, title, category, symbol, lessons, source, published } = row;
  return { course: { version: id, course, title, category, symbol, lessons: JSON.parse(lessons) }, source, published };
}

function readRecords(db, version) {
  const state = db.prepare('SELECT resource, revision, value FROM state WHERE version=? ORDER BY resource').all(version);
  const attempts = db.prepare(`SELECT question, choice, correct, submitted, stage, rule, event, sequence FROM attempt
    WHERE version=? ORDER BY rowid`).all(version).map((item, i) => ({
      ...item, correct: Boolean(item.correct), event: item.event ?? legacyAttempt(version, item, i + 1),
      sequence: item.sequence ?? i + 1
    }));
  const passes = db.prepare('SELECT stage, passed, rule FROM pass_record WHERE version=? ORDER BY stage').all(version);
  const progress = state.find(row => row.resource === 'progress');
  const drafts = state.filter(row => row.resource.startsWith('drafts/') && row.value !== 'null')
    .map(row => ({ question: row.resource.slice('drafts/'.length), choice: JSON.parse(row.value) }));
  const records = { progress: progress ? JSON.parse(progress.value) : null, drafts, attempts, passes };
  return {
    records: { ...records, clocks: withLegacyClocks(records, readClocks(db, version)) },
    revisions: state.map(({ resource, revision }) => [resource, revision])
  };
}

function withLegacyClocks(records, clocks = {}) {
  for (const [key, value] of valuesOf(records)) clocks[key] ??= legacyClock(key, value);
  for (const { question } of records.attempts) {
    const key = `drafts/${question}`;
    clocks[key] ??= legacyConsumedClock(key);
  }
  return clocks;
}

function lessonIndex(lessons) {
  const stages = stagesFor(lessons);
  const lessonStages = new Map(stages.flatMap(s => s.lessons.map(id => [id, s.number])));
  const questions = new Map(lessons.filter(l => l.exercise).map(l => [l.exercise.id, l]));
  return { stages, lessonStages, questions };
}

function replayAttempts({ stages, lessonStages, questions }, attempts, portable) {
  const expected = [];
  const correct = new Set();
  const events = new Set();
  let previous;
  for (const item of attempts) {
    fields(item, '提交历史', ['question', 'choice', 'correct', 'submitted', 'stage', 'rule',
      ...(portable ? ['event', 'sequence'] : [])]);
    if (portable) {
      requireValid(typeof item.event === 'string' && eventId.test(item.event) && !events.has(item.event) &&
        Number.isSafeInteger(item.sequence) && item.sequence > 0 && item.sequence <= attempts.length &&
        (!previous || compareAttempts(previous, item) < 0), '提交标识重复或顺序无效');
      events.add(item.event);
      previous = item;
    }
    const { question, choice, submitted } = item;
    const lesson = questions.get(question);
    const stage = lessonStages.get(lesson?.id);
    requireValid(lesson?.exercise.answer !== undefined && stage === item.stage && stage <= expected.length + 1 &&
      item.rule === rule && time(submitted), '提交的题目、阶段、时间或判题规则无效');
    validateStudyValue([lesson], `drafts/${question}`, choice);
    const right = choice === lesson.exercise.answer;
    requireValid(item.correct === right, '提交结果与标准答案不符');
    if (right) correct.add(question);
    if (stage === expected.length + 1 && stages[stage - 1].questions.every(q => correct.has(q))) {
      expected.push({ stage, passed: submitted, rule });
    }
  }
  return expected;
}

function normalizeRecords(lessons, records, portable = true) {
  fields(records, '学习记录', ['progress', 'drafts', 'attempts', 'passes', ...(portable ? ['clocks'] : [])]);
  const { drafts, attempts, passes } = records;
  const index = lessonIndex(lessons);
  const { stages, lessonStages, questions } = index;
  requireValid(Array.isArray(drafts) && drafts.length <= questions.size &&
    Array.isArray(attempts) && Array.isArray(passes) && passes.length <= stages.length, '学习记录列表无效');
  const expected = replayAttempts(index, attempts, portable);
  requireValid(passes.length === expected.length, '阶段通过记录与提交历史不符');
  for (const [i, pass] of passes.entries()) {
    fields(pass, '阶段通过记录', ['stage', 'passed', 'rule']);
    requireValid(pass.stage === expected[i].stage && pass.passed === expected[i].passed &&
      pass.rule === rule, '阶段通过记录与提交历史不符');
  }
  const unlocked = id => (lessonStages.get(id) ?? 0) <= expected.length + 1;
  const seen = new Set();
  for (const item of drafts) {
    fields(item, '未提交草稿', ['question', 'choice']);
    const { question, choice } = item;
    const lesson = questions.get(question);
    requireValid(lesson && unlocked(lesson.id) && !seen.has(question), '草稿题目重复、不属于本版或尚未解锁');
    requireValid(validateStudyValue(lessons, `drafts/${question}`, choice) !== null, '草稿内容为空');
    seen.add(question);
  }
  let progress = records.progress;
  if (progress !== null) {
    fields(progress, '阅读进度', ['lesson', 'point', 'read', 'offset', 'completed', 'viewport']);
    progress = validateStudyValue(lessons, 'progress', progress);
    requireValid(unlocked(progress.lesson) && progress.read.every(unlocked), '阅读进度包含尚未解锁的小节');
    const read = new Set(progress.read);
    progress.read = lessons.filter(l => read.has(l.id)).map(l => l.id);
    progress.viewport ??= null;
  }
  const result = {
    progress, drafts: drafts.toSorted((a, b) => (a.question > b.question) - (a.question < b.question)),
    attempts, passes
  };
  if (portable) {
    const { clocks } = records;
    fields(clocks, '变更标记', ['position', 'completed', ...lessons.filter(l => unlocked(l.id)).map(l => `read/${l.id}`),
      ...[...questions].filter(([, l]) => unlocked(l.id)).map(([q]) => `drafts/${q}`)]);
    for (const clock of Object.values(clocks)) {
      requireValid(clock && typeof clock === 'object' && !Array.isArray(clock) && Object.keys(clock).length > 0 &&
        Object.entries(clock).every(([actor, count]) => clockActor.test(actor) && Number.isSafeInteger(count) &&
          count > 0 && count <= counterLimit), '变更标记无效');
    }
    requireValid([...valuesOf(result).keys()].every(key => Object.hasOwn(clocks, key)) &&
      attempts.every(({ question }) => Object.hasOwn(clocks, `drafts/${question}`)), '缺少学习记录的变更标记');
    result.clocks = clocks;
  }
  return result;
}

function readPack(value) {
  fields(value, '课程包', ['format', 'schema', 'rule', 'course', 'fingerprint', 'generated', 'records', 'integrity']);
  requireValid(value.format === format && [1, schema].includes(value.schema), '不支持的课程包格式或版本');
  requireValid(value.rule === rule, '课程包的考核规则与此应用不兼容');
  const course = validateCourse(value.course, '包内课程');
  requireValid(value.fingerprint === fingerprintFor(course), '课程内容指纹不符，文件可能已损坏');
  requireValid(typeof value.generated === 'boolean', '课程来源标记无效');
  const { integrity, ...payload } = value;
  const records = Object.hasOwn(value, 'records') ? normalizeRecords(course.lessons, value.records, value.schema === schema) : null;
  requireValid(typeof integrity === 'string' && hashText.test(integrity) &&
    integrity === digest({ ...payload, course, ...(records && { records }) }), '课程包校验失败，文件可能已损坏');
  if (records && value.schema === 1) {
    records.attempts = records.attempts.map((item, i) => ({
      ...item, event: legacyAttempt(course.version, item, i + 1), sequence: i + 1
    }));
    records.clocks = withLegacyClocks(records);
  }
  return { course, records, generated: value.generated, fingerprint: value.fingerprint, integrity,
    legacy: Boolean(records && value.schema === 1) };
}

function mergeRecords(lessons, local, incoming, decisions = {}, writer) {
  const events = new Map(local.attempts.map(item => [item.event, item]));
  const localCount = events.size;
  for (const item of incoming.attempts) {
    if (events.has(item.event) && digest(events.get(item.event)) !== digest(item)) {
      throw new Problem(409, '同一提交标识对应不同记录，无法安全合并');
    }
    events.set(item.event, item);
  }
  const attempts = [...events.values()].sort(compareAttempts);
  const index = lessonIndex(lessons);
  const passes = replayAttempts(index, attempts, true);
  const a = valuesOf(local);
  const b = valuesOf(incoming);
  const conflicts = [];
  const values = new Map();
  const clocks = {};
  const lessonTitles = new Map(lessons.map(lesson => [lesson.id, lesson.title]));
  function label(key, value) {
    if (key === 'position') {
      const point = { text: '讲解', example: '示例', exercise: '练习' };
      return value ? `${lessonTitles.get(value.lesson)} · ${point[value.point]}` : '未开始';
    }
    if (key === 'completed') return value ? '阅读已完成' : '未完成阅读';
    if (key.startsWith('read/')) return value ? '已读' : '未读';
    if (value === null) return '无待提交草稿';
    if (typeof value === 'string') return value;
    return `${String.fromCharCode(65 + value)} · ${index.questions.get(key.slice(7)).exercise.options[value]}`;
  }
  for (const key of new Set([...Object.keys(local.clocks), ...Object.keys(incoming.clocks)])) {
    const old = a.get(key) ?? defaultValue(key);
    const next = b.get(key) ?? defaultValue(key);
    const left = local.clocks[key] ?? {};
    const right = incoming.clocks[key] ?? {};
    const relation = compareClocks(left, right);
    let value = relation === -1 ? next : old;
    let clock = joinClocks(left, right);
    if (!relation && !equalValue(old, next)) {
      if (key === 'position' && old?.lesson === next?.lesson && old?.point === next?.point) {
        // Equivalent anchors converge even if both devices import in opposite directions.
        value = old.offset < next.offset || (old.offset === next.offset && JSON.stringify(old) < JSON.stringify(next)) ? old : next;
      } else {
        const title = key === 'position' ? '续学位置' : key === 'completed' ? '阅读完成状态' :
          key.startsWith('read/') ? `${lessonTitles.get(key.slice(5))} · 已读状态` :
            `${index.questions.get(key.slice(7)).title} · 草稿`;
        conflicts.push({ key, title, local: label(key, old), incoming: label(key, next) });
        value = decisions[key] === 'incoming' ? next : old;
        if (writer) clock = advance(clock, writer);
      }
    }
    values.set(key, value);
    clocks[key] = clock;
  }
  const read = lessons.filter(l => values.get(`read/${l.id}`)).map(l => l.id);
  const position = values.get('position');
  const completed = values.get('completed') && read.length === lessons.length;
  if (writer && values.get('completed') && !completed) clocks.completed = advance(clocks.completed, writer);
  const progress = position ? { ...position, read, ...(completed && { completed }) } : null;
  const drafts = [...values].filter(([key, value]) => key.startsWith('drafts/') && value !== null)
    .map(([key, choice]) => ({ question: key.slice(7), choice }));
  return {
    records: normalizeRecords(lessons, { progress, drafts, attempts, passes, clocks }),
    conflicts, newAttempts: attempts.length - localCount, sharedAttempts: incoming.attempts.length - (attempts.length - localCount)
  };
}

function recordSummary(lessons, { progress, drafts, attempts, passes }) {
  const lookup = new Map(lessons.filter(l => l.exercise).map(l => [l.exercise.id, l]));
  const point = { text: '讲解', example: '示例', exercise: '练习' };
  const last = attempts.at(-1);
  return {
    position: progress ? `${lessons.find(l => l.id === progress.lesson).title} · ${point[progress.point]}` : null,
    offset: progress?.offset, read: progress?.read.length ?? 0, completed: progress?.completed ?? false,
    drafts: drafts.map(({ question, choice }) => {
      const { title, exercise } = lookup.get(question);
      if (exercise.type === 'code') return { title, code: choice };
      return { title, choice, option: exercise.options[choice] };
    }),
    submissions: attempts.length, passed: passes.map(p => p.stage),
    latest: last ? { title: lookup.get(last.question).title, choice: last.choice,
      correct: last.correct, submitted: last.submitted } : null
  };
}

function restore(db, version, records) {
  for (const table of ['state', 'attempt', 'pass_record']) db.prepare(`DELETE FROM ${table} WHERE version=?`).run(version);
  const state = db.prepare('INSERT INTO state VALUES (?, ?, ?, ?, ?)');
  const attempt = db.prepare(`INSERT INTO attempt (version, question, revision, choice, correct, submitted, stage, rule, event, sequence)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const pass = db.prepare('INSERT INTO pass_record VALUES (?, ?, ?, ?)');
  const drafts = new Map();
  for (const { question, choice, correct, submitted, stage, event, sequence } of records.attempts) {
    const revision = (drafts.get(question)?.revision ?? 0) + 1;
    attempt.run(version, question, revision, choice, Number(correct), submitted, stage, rule, event, sequence);
    drafts.set(question, { revision: revision + 1, choice: null, updated: submitted });
  }
  const now = Date.now();
  for (const { question, choice } of records.drafts) {
    drafts.set(question, { revision: (drafts.get(question)?.revision ?? 0) + 1, choice, updated: now });
  }
  if (records.progress) state.run(version, 'progress', 1, JSON.stringify(records.progress), now);
  for (const [question, { revision, choice, updated }] of drafts) {
    state.run(version, `drafts/${question}`, revision, JSON.stringify(choice), updated);
  }
  for (const { stage, passed } of records.passes) pass.run(version, stage, passed, rule);
}

function payloadFor(course, generated, records) {
  return { format, schema: records ? schema : 1, rule, course, fingerprint: fingerprintFor(course),
    generated, ...(records && { records }) };
}

function readLearningRecords(db) {
  return db.prepare(`SELECT v.id FROM course_version v JOIN publication p ON p.version=v.id
    ORDER BY v.rowid`).all().map(({ id }) => {
    const item = readCourse(db, id);
    const normalized = normalizeRecords(item.course.lessons, readRecords(db, id).records);
    return {
      version: id,
      course: item.course.course,
      title: item.course.title,
      fingerprint: fingerprintFor(item.course),
      records: normalized
    };
  });
}

function learningRecordsPayload(db) {
  const payload = { format: recordsFormat, schema: recordsSchema, records: readLearningRecords(db) };
  return { ...payload, integrity: digest(payload) };
}

function readLearningRecordsPack(value) {
  fields(value, '学习记录包', ['format', 'schema', 'records', 'integrity']);
  requireValid(value.format === recordsFormat && value.schema === recordsSchema, '不支持的学习记录包格式或版本');
  requireValid(Array.isArray(value.records) && value.records.length <= 1000, '学习记录列表无效');
  const seen = new Set();
  for (const [index, item] of value.records.entries()) {
    const path = `学习记录 ${index + 1}`;
    fields(item, path, ['version', 'course', 'title', 'fingerprint', 'records']);
    requireValid(typeof item.version === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(item.version) &&
      !seen.has(item.version), `${path}.version 无效或重复`);
    requireValid(typeof item.course === 'string' && item.course.length > 0 &&
      typeof item.title === 'string' && item.title.length > 0 && hashText.test(item.fingerprint),
      `${path}的课程标识或指纹无效`);
    seen.add(item.version);
    fields(item.records, `${path}.records`, ['progress', 'drafts', 'attempts', 'passes', 'clocks']);
  }
  const { integrity, ...payload } = value;
  requireValid(typeof integrity === 'string' && hashText.test(integrity) && integrity === digest(payload),
    '学习记录包校验失败，文件可能已损坏');
  return value;
}

function inspectLearningRecords(db, pack) {
  const local = [];
  const missing = [];
  const conflicts = [];
  const plans = [];
  for (const incoming of pack.records) {
    const target = readCourse(db, incoming.version);
    if (!target) {
      missing.push({ version: incoming.version, title: incoming.title });
      continue;
    }
    if (fingerprintFor(target.course) !== incoming.fingerprint) {
      throw new Problem(409, `版本 ${incoming.version} 的课程内容不同，未导入学习记录`);
    }
    const localRecords = normalizeRecords(target.course.lessons, readRecords(db, incoming.version).records);
    const incomingRecords = normalizeRecords(target.course.lessons, incoming.records);
    const reconciliation = mergeRecords(target.course.lessons, localRecords, incomingRecords);
    const prefix = key => `${incoming.version}:${key}`;
    const items = reconciliation.conflicts.map(item => ({ ...item, key: prefix(item.key) }));
    conflicts.push(...items);
    const changed = digest(localRecords) !== digest(reconciliation.records);
    plans.push({ incoming, target, localRecords, incomingRecords, reconciliation, changed });
    local.push({
      version: incoming.version,
      title: target.course.title,
      action: changed || items.length ? 'merge' : 'keep',
      incoming: recordSummary(target.course.lessons, incomingRecords),
      local: recordSummary(target.course.lessons, localRecords),
      newAttempts: reconciliation.newAttempts,
      sharedAttempts: reconciliation.sharedAttempts,
      differences: ['progress', 'drafts', 'attempts', 'passes']
        .filter(key => digest(incomingRecords[key]) !== digest(localRecords[key]))
    });
  }
  return { plans, local, missing, conflicts };
}

function checkPackSize(payload) {
  if (Buffer.byteLength(JSON.stringify({ ...payload, integrity: '0'.repeat(64) })) > packLimit) {
    throw new Problem(413, '课程记录合计超过 32 MiB，未写入或导出');
  }
}

export function courseTransfer() {
  const secret = randomBytes(32);
  function inspect(db, pack) {
    const { course, records, integrity, fingerprint } = pack;
    const target = readCourse(db, course.version);
    if (target && fingerprintFor(target.course) !== fingerprint) {
      throw new Problem(409, '同一版本 ID 已存在，但课程内容不同；未导入，也不会覆盖');
    }
    const local = target && records ? readRecords(db, course.version) : { records: empty(), revisions: [] };
    local.records = normalizeRecords(course.lessons, local.records);
    const differences = records ? ['progress', 'drafts', 'attempts', 'passes']
      .filter(key => digest(records[key]) !== digest(local.records[key])) : [];
    const reconciliation = target && records && mergeRecords(course.lessons, local.records, records);
    let action = target ? 'keep' : 'install';
    if (reconciliation && (reconciliation.conflicts.length || digest(reconciliation.records) !== digest(local.records))) {
      action = Object.keys(local.records.clocks).length ? 'merge' : 'restore';
    }
    const token = createHmac('sha256', secret)
      .update(JSON.stringify([integrity, target?.published, local.revisions, digest(local.records)])).digest('hex');
    return { target, local: local.records, differences, reconciliation, action, token };
  }
  function recordsToken(pack, inspection) {
    const snapshot = inspection.plans.map(plan => [plan.incoming.version, digest(plan.localRecords)]);
    return createHmac('sha256', secret)
      .update(JSON.stringify([pack.integrity, snapshot])).digest('hex');
  }
  return {
    download(db, version, body) {
      fields(body, '导出课程包', ['published', 'records']);
      requireValid(typeof body.records === 'boolean', '请选择课程包范围');
      const payload = transaction(db, () => {
        const row = readCourse(db, version);
        if (!row) throw new Problem(404, '找不到课程版本');
        if (row.published !== body.published) throw new Problem(409, '课程版本已变化，请返回课程库重新选择');
        const { course, source } = row;
        return payloadFor(course, ['ai', 'pack-ai'].includes(source),
          body.records && normalizeRecords(course.lessons, readRecords(db, version).records));
      });
      checkPackSize(payload);
      return { ...payload, integrity: digest(payload) };
    },
    preview(db, body) {
      const pack = readPack(body);
      const { action, token, differences, local, reconciliation } = transaction(db, () => inspect(db, pack));
      const { course: { course, version, title, lessons }, records } = pack;
      return { course, version, title, total: lessons.length, stages: stagesFor(lessons).length,
        action, token, differences, incoming: records && recordSummary(lessons, records), legacy: pack.legacy,
        local: action === 'merge' ? recordSummary(lessons, local) : null,
        ...(action === 'merge' && {
          conflicts: reconciliation.conflicts, newAttempts: reconciliation.newAttempts, sharedAttempts: reconciliation.sharedAttempts
        }) };
    },
    import(db, body) {
      fields(body, '导入确认', ['pack', 'token', 'choices']);
      requireValid(typeof body.token === 'string' && hashText.test(body.token), '请先预览并确认要导入的课程包');
      const pack = readPack(body.pack);
      const { course, records } = pack;
      return transaction(db, () => {
        const { action, token, target, local, reconciliation } = inspect(db, pack);
        if (body.token !== token) throw new Problem(409, '文件或目标记录已变化，请重新预览后确认');
        const conflicts = reconciliation?.conflicts ?? [];
        fields(body.choices, '冲突选择', conflicts.map(item => item.key));
        requireValid(conflicts.every(({ key }) => ['local', 'incoming'].includes(body.choices[key])), '请逐项选择如何合并');
        if (!target) insertCourses(db, [course], pack.generated ? 'pack-ai' : 'pack');
        if (records && action !== 'keep') {
          const merged = !reconciliation ? records : mergeRecords(
            course.lessons, local, records, body.choices, writerFor(db, course.version)
          ).records;
          checkPackSize(payloadFor(course, pack.generated, merged));
          const viewed = ({ clocks, ...rest }) => digest(rest);
          if (!target || viewed(local) !== viewed(merged)) {
            if (target) db.prepare('UPDATE publication SET published=? WHERE version=?')
              .run(publicationStamp(target.published), course.version);
            restore(db, course.version, merged);
          }
          storeClocks(db, course.version, merged.clocks);
        }
        return { version: course.version, action };
      });
    },
    recordsDownload(db) {
      const payload = learningRecordsPayload(db);
      checkPackSize(payload);
      return payload;
    },
    recordsPreview(db, body) {
      const pack = readLearningRecordsPack(body);
      const inspection = transaction(db, () => inspectLearningRecords(db, pack));
      return {
        format: recordsFormat,
        schema: recordsSchema,
        token: recordsToken(pack, inspection),
        courses: inspection.local,
        missing: inspection.missing,
        conflicts: inspection.conflicts
      };
    },
    recordsImport(db, body) {
      fields(body, '学习记录导入确认', ['pack', 'token', 'choices']);
      requireValid(typeof body.token === 'string' && hashText.test(body.token),
        '请先预览并确认要导入的学习记录');
      const pack = readLearningRecordsPack(body.pack);
      return transaction(db, () => {
        const inspection = inspectLearningRecords(db, pack);
        if (body.token !== recordsToken(pack, inspection)) {
          throw new Problem(409, '文件或本机学习记录已变化，请重新预览后确认');
        }
        fields(body.choices, '冲突选择', inspection.conflicts.map(item => item.key));
        requireValid(inspection.conflicts.every(({ key }) => ['local', 'incoming'].includes(body.choices[key])),
          '请逐项选择如何合并学习记录');
        const imported = [];
        for (const plan of inspection.plans) {
          const choices = Object.fromEntries(inspection.conflicts
            .filter(item => item.key.startsWith(`${plan.incoming.version}:`))
            .map(item => [item.key.slice(plan.incoming.version.length + 1), body.choices[item.key]]));
          const merged = mergeRecords(plan.target.course.lessons, plan.localRecords, plan.incomingRecords,
            choices, writerFor(db, plan.incoming.version)).records;
          const viewed = ({ clocks, ...rest }) => digest(rest);
          if (viewed(plan.localRecords) !== viewed(merged)) {
            restore(db, plan.incoming.version, merged);
            imported.push(plan.incoming.version);
          }
          storeClocks(db, plan.incoming.version, merged.clocks);
        }
        return { imported, missing: inspection.missing.map(item => item.version) };
      });
    }
  };
}
