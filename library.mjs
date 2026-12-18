import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { trackRecordChange } from './learning-sync.mjs';
import { codeDraftError, codeLanguages } from './public/code-draft.js';
import { pdfLimits, pdfPage, pdfSections } from './public/pdf-scope.js';
import { excerptId, sourceId, webLimits, webParagraphs } from './public/web-scope.js';

export class Problem extends Error {
  constructor(status, message, current) {
    super(message);
    this.status = status;
    this.current = current;
  }
}

export function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function invalid(path, message) {
  throw new Problem(400, `${path}：${message}`);
}

function validateCodeCases(cases, path) {
  fields(cases, path, ['samples', 'hidden']);
  for (const [name, limit] of [['samples', 3], ['hidden', 5]]) {
    if (!Array.isArray(cases[name]) || cases[name].length < 1 || cases[name].length > limit)
      invalid(`${path}.${name}`, `需要 1 至 ${limit} 组用例`);
    for (const [i, item] of cases[name].entries()) {
      const at = `${path}.${name}[${i}]`;
      fields(item, at, ['input', 'output']);
      for (const value of [item.input, item.output]) {
        if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0') || Buffer.byteLength(value) > 2048)
          invalid(at, '输入和预期输出均须为不超过 2 KiB 的有效文本');
      }
    }
  }
}

function validateOpenDraft(value, path) {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0') ||
      value.length > 24000 || [...value].length > 12000) {
    invalid(path, '开放题回答须为不超过 12000 个字符的有效文本');
  }
  return value;
}

export function fields(value, path, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, '需要 JSON 对象');
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid(path, '含有不支持的字段');
}

export function text(value, path, max) {
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed() ||
      value.includes('\0') || value.length > max * 2 || [...value].length > max) {
    invalid(path, `需要非空文本，最多 ${max} 个字符`);
  }
  return value;
}

function identifier(value, path, used) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    invalid(path, 'ID 限 1 至 64 位英文字母、数字、下划线或连字符');
  }
  if (used?.has(value)) invalid(path, 'ID 重复');
  used?.add(value);
}

function validateWebRefs(lesson, path) {
  const refs = lesson.webRefs;
  fields(refs, path, ['sources', 'excerpts', 'paragraphs', 'example', 'summary', 'exercise']);
  if (lesson.pdfRefs !== undefined || !lesson.example || !lesson.note || lesson.exercise?.answer === undefined ||
      !lesson.exercise.explanation || ![refs.sources, refs.excerpts].every(items =>
        Array.isArray(items) && items.length >= 1 && items.length <= webLimits.selected)) {
    invalid(path, '需提供网页出处、摘录定位、各段引用和完整练习');
  }
  const sources = new Set();
  for (const item of refs.sources) {
    fields(item, path, ['id', 'title', 'url', 'readAt']);
    text(item.title, '网页标题', 200);
    const url = URL.parse(text(item.url, '网页地址', 4096));
    if (typeof item.id !== 'string' || !sourceId.test(item.id) || sources.has(item.id) ||
        url?.protocol !== 'https:' || url.href !== item.url || url.username || url.password || url.port || url.hash ||
        !Number.isSafeInteger(item.readAt) || item.readAt < 1 || item.readAt > 8.64e15) {
      invalid(path, '网页出处无效');
    }
    sources.add(item.id);
  }
  const located = new Set();
  const excerpts = new Set();
  for (const item of refs.excerpts) {
    fields(item, path, ['id', 'sourceId', 'paragraph']);
    if (!sources.has(item.sourceId) || !Number.isInteger(item.paragraph) || item.paragraph < 1 || item.paragraph > 12000 ||
        item.id !== excerptId(item.sourceId, item.paragraph) || excerpts.has(item.id)) invalid(path, '摘录定位无效');
    located.add(item.sourceId);
    excerpts.add(item.id);
  }
  const cited = new Set();
  function check(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > excerpts.size || new Set(ids).size !== ids.length ||
        ids.some(id => !excerpts.has(id))) invalid(path, '引用必须指向已知摘录');
    ids.forEach(id => cited.add(id));
  }
  for (const [key, value] of [['paragraphs', lesson.text], ['example', lesson.example], ['summary', lesson.note]]) {
    if (!Array.isArray(refs[key]) || refs[key].length !== webParagraphs(value).length) invalid(path, '引用需逐段对应');
    refs[key].forEach(check);
  }
  check(refs.exercise);
  if (cited.size !== excerpts.size || located.size !== sources.size) invalid(path, '不保留未引用的网页出处或摘录定位');
}

export function validateCourse(item, path, versions) {
  fields(item, path, ['course', 'version', 'title', 'category', 'symbol', 'lessons']);
  const { course, version, title, category = '未分类', lessons } = item;
  identifier(course, `${path}.course`);
  identifier(version, `${path}.version`, versions);
  if (['home', 'library'].includes(version)) invalid(`${path}.version`, '不能使用保留名称 home 或 library');
  text(title, `${path}.title`, 100);
  text(category, `${path}.category`, 30);
  const symbol = item.symbol === undefined ? [...title.trim()][0] : text(item.symbol, `${path}.symbol`, 1);
  if (!Array.isArray(lessons) || !lessons.length || lessons.length > 100) {
    invalid(`${path}.lessons`, '需要 1 至 100 节');
  }
  const sections = new Set();
  const questions = new Set();
  for (const [i, lesson] of lessons.entries()) {
    const at = `${path} 第 ${i + 1} 节`;
    fields(lesson, at, ['id', 'title', 'text', 'example', 'note', 'exercise', 'newStage', 'pdfRefs', 'webRefs']);
    if (lesson.newStage !== undefined && (typeof lesson.newStage !== 'boolean' || (!i && lesson.newStage))) {
      invalid(`${at}.newStage`, '需要布尔值，第一节不能另起阶段');
    }
    identifier(lesson.id, `${at}.id`, sections);
    text(lesson.title, `${at}.title`, 100);
    text(lesson.text, `${at}.text`, 30000);
    if (lesson.example !== undefined) text(lesson.example, `${at}.example`, 10000);
    if (lesson.note !== undefined) {
      if (!lesson.example) invalid(`${at}.note`, '缺少示例');
      text(lesson.note, `${at}.note`, 3000);
    }
    const q = lesson.exercise;
    if (lesson.pdfRefs !== undefined) {
      fields(lesson.pdfRefs, `${at} PDF 引用`, Object.keys(pdfSections));
      const refs = Object.keys(pdfSections).map(key => lesson.pdfRefs[key]);
      if (!lesson.example || !lesson.note || q?.answer === undefined || !q.explanation ||
          refs.some(pages => !Array.isArray(pages) || !pages.length || pages.length > pdfLimits.selected ||
            pages.some((page, i) => !pdfPage(page) || (i && page <= pages[i - 1]))) ||
          new Set(refs.flat()).size > pdfLimits.selected) {
        invalid(at, 'PDF 引用必须为各部分提供有效页号');
      }
    }
    if (lesson.webRefs !== undefined) validateWebRefs(lesson, `${at} 网页引用`);
    if (q === undefined) continue;
    const code = q?.type === 'code';
    const open = q?.type === 'open';
    fields(q, `${at} 练习`, code || open ? ['id', 'prompt', 'type', ...(code ? ['language', 'cases'] : ['rubric'])] :
      ['id', 'prompt', 'options', 'answer', 'explanation']);
    identifier(q.id, `${at}.exercise.id`, questions);
    text(q.prompt, `${at}.exercise.prompt`, 1000);
    if (code) {
      if (typeof q.language !== 'string' || !Object.hasOwn(codeLanguages, q.language)) {
        invalid(`${at}.exercise.language`, `编程题语言须为 ${Object.keys(codeLanguages).join('、')} 之一`);
      }
      if (q.cases !== undefined) {
        if (q.language !== 'c') invalid(`${at}.exercise.cases`, '当前仅 C 编程题支持判题用例');
        validateCodeCases(q.cases, `${at}.exercise.cases`);
      }
      continue;
    }
    if (open) {
      text(q.rubric, `${at}.exercise.rubric`, 5000);
      continue;
    }
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 8) {
      invalid(`${at}.exercise.options`, '需要 2 至 8 个选项');
    }
    const options = q.options.map((option, index) => text(option, `${at} 选项 ${index + 1}`, 500).trim());
    if (new Set(options).size !== options.length) invalid(`${at}.exercise.options`, '选项不能重复');
    if (q.answer !== undefined && (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= options.length)) {
      invalid(`${at}.exercise.answer`, `正确选项序号应为 0 至 ${options.length - 1} 的整数`);
    }
    if (q.explanation !== undefined) {
      if (q.answer === undefined) invalid(`${at}.exercise.explanation`, '请先设置正确选项');
      text(q.explanation, `${at}.exercise.explanation`, 3000);
    }
  }
  for (const stage of stagesFor(lessons)) {
    if (!stage.questions.length) invalid(`${path} 第 ${stage.number} 阶段`, '每个考核阶段至少需要一道有正确选项的题');
  }
  return { course, version, title, category, symbol, lessons };
}

function validateBatch(body) {
  const items = Array.isArray(body) ? body : [body];
  if (!items.length || items.length > 20) invalid('课程文件', '需要 1 至 20 个课程版本');
  const versions = new Set();
  return items.map((item, i) => validateCourse(item, `课程 ${i + 1}`, versions));
}

export function insertCourses(db, courses, source) {
  const exists = db.prepare('SELECT 1 FROM course_version WHERE id=?');
  for (const { version } of courses) {
    if (exists.get(version)) throw new Problem(409, `版本 ${version} 已存在，请使用新的版本 ID`);
  }
  const insert = db.prepare('INSERT INTO course_version VALUES (?, ?, ?, ?, ?, ?)');
  const record = db.prepare('INSERT INTO publication VALUES (?, ?, ?)');
  const now = publicationStamp();
  for (const { version, course, title, symbol, category, lessons } of courses) {
    insert.run(version, course, title, symbol, category, JSON.stringify(lessons));
    record.run(version, source, now);
  }
}

let lastPublication = 0;
export function publicationStamp(previous = 0) {
  lastPublication = Math.max(Date.now(), lastPublication + 1, previous + 1);
  return lastPublication;
}

export function publish(db, body, source) {
  if (source === 'manual' && Array.isArray(body)) invalid('手动创建', '每次只能创建一门课');
  const courses = validateBatch(body);
  transaction(db, () => insertCourses(db, courses, source));
  return { versions: courses.map(item => item.version) };
}

export function openLibrary(file, demo) {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=2000');
    transaction(db, () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS library (kind TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS course_version (
          id TEXT PRIMARY KEY, course TEXT NOT NULL, title TEXT NOT NULL,
          symbol TEXT NOT NULL, category TEXT NOT NULL, lessons TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS publication (
          version TEXT PRIMARY KEY REFERENCES course_version(id), source TEXT NOT NULL, published INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS state (
          version TEXT REFERENCES course_version(id), resource TEXT NOT NULL,
          revision INTEGER NOT NULL, value TEXT NOT NULL, updated INTEGER NOT NULL,
          PRIMARY KEY (version, resource)
        );
        CREATE TABLE IF NOT EXISTS attempt (
          version TEXT REFERENCES course_version(id), question TEXT NOT NULL, revision INTEGER NOT NULL,
          choice INTEGER NOT NULL, correct INTEGER NOT NULL, submitted INTEGER NOT NULL,
          stage INTEGER NOT NULL, rule TEXT NOT NULL, PRIMARY KEY (version, question, revision)
        );
        CREATE TABLE IF NOT EXISTS pass_record (
          version TEXT REFERENCES course_version(id), stage INTEGER NOT NULL,
          passed INTEGER NOT NULL, rule TEXT NOT NULL, PRIMARY KEY (version, stage)
        );
        CREATE TABLE IF NOT EXISTS record_replica (id INTEGER PRIMARY KEY, secret TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS record_clock (
          version TEXT PRIMARY KEY REFERENCES course_version(id) ON DELETE CASCADE, clocks TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS route (
          id TEXT PRIMARY KEY, title TEXT NOT NULL, active INTEGER NOT NULL, revision INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS route_step (
          route TEXT NOT NULL REFERENCES route(id) ON DELETE CASCADE,
          position INTEGER NOT NULL, version TEXT NOT NULL REFERENCES course_version(id),
          requirement TEXT NOT NULL, PRIMARY KEY (route, position), UNIQUE (route, version)
        );
        CREATE INDEX IF NOT EXISTS route_version ON route_step(version);
        CREATE TABLE IF NOT EXISTS generation_job (
          id TEXT PRIMARY KEY, course TEXT NOT NULL, topic TEXT NOT NULL, depth TEXT NOT NULL,
          outline TEXT, selected INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1,
          request TEXT, expires INTEGER, error TEXT,
          version TEXT UNIQUE REFERENCES course_version(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS ai_feedback (
          version TEXT NOT NULL REFERENCES course_version(id) ON DELETE CASCADE,
          question TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          kind TEXT NOT NULL,
          opinion TEXT NOT NULL,
          local TEXT NOT NULL,
          created INTEGER NOT NULL,
          PRIMARY KEY (version, question, fingerprint)
        );
        CREATE INDEX IF NOT EXISTS ai_feedback_version ON ai_feedback(version, question, created);
      `);
      const attemptColumns = new Set(db.prepare('PRAGMA table_info(attempt)').all().map(column => column.name));
      if (!attemptColumns.has('event')) db.exec('ALTER TABLE attempt ADD COLUMN event TEXT; ALTER TABLE attempt ADD COLUMN sequence INTEGER');
      if (!db.prepare("SELECT 1 FROM pragma_table_info('generation_job') WHERE name='custom'").get()) {
        db.exec('ALTER TABLE generation_job ADD COLUMN custom TEXT');
      }
      if (!db.prepare("SELECT 1 FROM pragma_table_info('generation_job') WHERE name='pdf'").get()) {
        db.exec('ALTER TABLE generation_job ADD COLUMN pdf TEXT');
      }
      if (!db.prepare("SELECT 1 FROM pragma_table_info('generation_job') WHERE name='web'").get()) {
        db.exec('ALTER TABLE generation_job ADD COLUMN web TEXT');
      }
      if (!db.prepare('SELECT 1 FROM record_replica WHERE id=1').get()) {
        db.prepare('INSERT INTO record_replica VALUES (1, ?)').run(randomUUID());
      }
      const kind = demo ? 'demo' : 'personal';
      const existing = db.prepare('SELECT kind FROM library').get();
      if (existing && existing.kind !== kind) throw new Error('学习库类型不匹配');
      if (existing) return;
      db.prepare('INSERT INTO library VALUES (?)').run(kind);
      if (demo) {
        const courses = JSON.parse(readFileSync(new URL('./tests/fixtures/courses.json', import.meta.url)));
        insertCourses(db, validateBatch(courses), 'demo');
      }
    });
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

export function listCourses(db, courseId = null) {
  return db.prepare(`
    SELECT v.id, v.course, v.title, v.category, v.symbol, v.lessons,
      (SELECT coalesce(sum(revision), 0) FROM state WHERE version=v.id) AS changes,
      (SELECT count(*) FROM attempt WHERE version=v.id) AS submissions,
      (SELECT json_group_array(stage) FROM pass_record WHERE version=v.id AND rule=?) AS passes,
      (SELECT json_group_array(r.title) FROM route_step s JOIN route r ON r.id=s.route
        WHERE s.version=v.id) AS referencesJson,
      pub.source, pub.published, p.value,
      (SELECT max(updated) FROM state WHERE version=v.id) AS updated, (SELECT count(*) FROM state d
        WHERE d.version=v.id AND d.resource LIKE 'drafts/%' AND d.value!='null') AS drafts
    FROM course_version v LEFT JOIN state p ON p.version=v.id AND p.resource='progress'
    LEFT JOIN publication pub ON pub.version=v.id
    WHERE ? IS NULL OR v.course=?
    ORDER BY v.rowid
  `).all(rule, courseId, courseId).map(({ value, lessons, passes, referencesJson, ...course }) => {
    const items = JSON.parse(lessons);
    const stages = stagesFor(items);
    const passed = new Set(JSON.parse(passes));
    return { ...course, total: items.length, stages: stages.length, progress: JSON.parse(value),
      passed: stages.filter(s => passed.has(s.number)).length,
      pendingStage: stages.find(s => !passed.has(s.number))?.number ?? null,
      ...(items.some(item => item.pdfRefs) && { pdf: true }),
      ...(items.some(item => item.webRefs) && { web: true }),
      routes: JSON.parse(referencesJson) };
  });
}

export function deleteCourse(db, course, body) {
  const { scope, versions } = body ?? {};
  if (!['version', 'course'].includes(scope) || !Array.isArray(versions) || !versions.length ||
      (scope === 'version' && versions.length !== 1)) {
    throw new Problem(400, '请明确选择要删除的课程版本');
  }
  const expected = new Map(versions.map(item => [item?.id, item]));
  return transaction(db, () => {
    const selected = listCourses(db, course).filter(item => scope === 'course' || expected.has(item.id));
    // Submitting also advances the draft revision, invalidating any open confirmation.
    if (selected.length !== versions.length || selected.some(({ id, published, changes }) => {
      const snapshot = expected.get(id);
      return snapshot?.published !== published || snapshot.changes !== changes;
    })) {
      throw new Problem(409, '课程或学习记录已变化，请刷新课程库后重新确认');
    }
    const linked = new Set(selected.flatMap(item => item.routes));
    if (linked.size) throw new Problem(409, `请先从以下路线移除所选版本：${[...linked].join('、')}`);
    const clearPasses = db.prepare('DELETE FROM pass_record WHERE version=?');
    const clearAttempts = db.prepare('DELETE FROM attempt WHERE version=?');
    const clearState = db.prepare('DELETE FROM state WHERE version=?');
    const clearFeedback = db.prepare('DELETE FROM ai_feedback WHERE version=?');
    const clearPublication = db.prepare('DELETE FROM publication WHERE version=?');
    const remove = db.prepare('DELETE FROM course_version WHERE course=? AND id=?');
    for (const { id } of selected) {
      clearPasses.run(id);
      clearAttempts.run(id);
      clearState.run(id);
      clearFeedback.run(id);
      clearPublication.run(id);
      remove.run(course, id);
    }
    return { deleted: selected.map(item => item.id) };
  });
}

export function routeLibrary(db) {
  const courses = listCourses(db);
  const byVersion = new Map(courses.map(c => [c.id, c]));
  const steps = db.prepare('SELECT version, requirement FROM route_step WHERE route=? ORDER BY position');
  const routes = db.prepare('SELECT * FROM route ORDER BY rowid').all().map(row => {
    const items = steps.all(row.id).map(({ version, requirement }) => {
      const course = byVersion.get(version);
      const met = requirement === 'reading' ? course.progress?.completed === true :
        requirement === 'assessment' && course.stages > 0 && !course.pendingStage;
      return { version, requirement, met };
    });
    // Independent passes ahead of a gap count only after that gap closes.
    const next = items.findIndex(item => !item.met);
    return { ...row, active: Boolean(row.active), steps: items, next };
  });
  return { courses, routes };
}

export function routeStudy(db, id, version) {
  const route = routeLibrary(db).routes.find(item => item.id === id);
  if (!route?.active) throw new Problem(409, '路线已退出或删除，请重新选择路线');
  const index = route.steps.findIndex(item => item.version === version);
  if (index < 0 || (route.next !== -1 && index > route.next)) {
    throw new Problem(403, '该版本不在路线中或尚未解锁，请重新查看路线');
  }
  return study(db, version);
}

export function changeRoute(db, id, body, method) {
  const creating = method === 'POST';
  const removing = method === 'DELETE';
  fields(body, '路线', creating ? ['title', 'steps'] :
    removing ? ['revision'] : ['revision', 'title', 'steps', 'active']);
  return transaction(db, () => {
    if (creating) id = randomUUID();
    else {
      const current = db.prepare('SELECT revision FROM route WHERE id=?').get(id);
      if (!current || body.revision !== current.revision) {
        throw new Problem(409, '路线已变化或删除，请刷新后重新确认');
      }
    }
    if (removing) {
      db.prepare('DELETE FROM route WHERE id=?').run(id);
      return { deleted: id };
    }
    const title = text(body.title, '路线名称', 100).trim();
    const { steps, active = true } = body;
    if (!creating && typeof body.active !== 'boolean') invalid('路线', '请确认是否加入路线');
    if (!Array.isArray(steps) || !steps.length || steps.length > 100) invalid('路线', '请选择 1 至 100 个课程版本');
    if (creating) db.prepare('INSERT INTO route VALUES (?, ?, 1, 1)').run(id, title);
    else {
      db.prepare('UPDATE route SET title=?, active=?, revision=revision+1 WHERE id=?').run(title, Number(active), id);
      db.prepare('DELETE FROM route_step WHERE route=?').run(id);
    }
    const insert = db.prepare('INSERT INTO route_step VALUES (?, ?, ?, ?)');
    const used = new Set();
    for (const [i, item] of steps.entries()) {
      const at = `第 ${i + 1} 步`;
      fields(item, at, ['version', 'published', 'requirement']);
      identifier(item.version, at, used);
      const { lessons, published } = versionFor(db, item.version);
      if (published !== item.published) throw new Problem(409, `${at}课程版本已变化，请刷新后重新选择`);
      const required = stagesFor(lessons).length ? 'assessment' : 'reading';
      if (item.requirement !== required) invalid(at, required === 'assessment' ? '须通过全部阶段考核' : '请确认以完成阅读为条件');
      insert.run(id, i, item.version, required);
    }
    return { id };
  });
}

function versionFor(db, version) {
  const row = db.prepare(`SELECT v.lessons, pub.published FROM course_version v
    LEFT JOIN publication pub ON pub.version=v.id WHERE v.id=?`).get(version);
  if (!row) throw new Problem(404, '找不到课程版本');
  return { lessons: JSON.parse(row.lessons), published: row.published };
}

function feedbackFingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function feedbackText(value, path, max) {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0') ||
      value.length > max * 2 || [...value].length > max) {
    throw new Problem(400, `${path}：需要有效文本，最多 ${max} 个字符`);
  }
  return value;
}

export function prepareFeedback(db, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Problem(400, '批改请求无效');
  const version = body.version;
  const question = body.question;
  if (typeof version !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(version) ||
      typeof question !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(question) ||
      !Number.isSafeInteger(body.published) || body.published < 1) {
    throw new Problem(400, '批改请求缺少课程版本或题目');
  }
  const { lessons, published } = versionFor(db, version);
  if (body.published !== published) throw new Problem(410, '原课程版本已重新导入或学习记录已替换，请重新打开');
  const lesson = lessons.find(item => item.exercise?.id === question);
  if (!lesson) throw new Problem(404, '题目不属于此课程版本');
  const exercise = lesson.exercise;
  const submission = body.submission;
  if (!submission || typeof submission !== 'object' || Array.isArray(submission)) {
    throw new Problem(400, '缺少本次作答');
  }
  if (exercise.type === 'code') {
    if (!Number.isSafeInteger(submission.revision) || submission.revision < 1) {
      throw new Problem(400, '请先保存当前代码草稿');
    }
    const draft = readState(db, version, `drafts/${question}`);
    if (draft.revision !== submission.revision || typeof draft.value !== 'string' || !draft.value.trim()) {
      throw new Problem(409, '代码草稿已变化，请重新打开题目');
    }
    const local = body.local;
    if (!local || typeof local !== 'object' || Array.isArray(local) ||
        !['judge', 'compile-error', 'compile-limit'].includes(local.kind)) {
      throw new Problem(400, '缺少本地判题结果');
    }
    const normalizedLocal = local.kind === 'judge' ? { kind: 'judge', passed: Boolean(local.passed) } :
      { kind: local.kind, reason: feedbackText(String(local.reason ?? ''), '本地结果', 80) };
    const payload = {
      version, question, kind: 'code', prompt: exercise.prompt, language: exercise.language,
      code: draft.value, local: normalizedLocal
    };
    return {
      version, question, kind: 'code', fingerprint: feedbackFingerprint(payload),
      input: JSON.stringify({ question: exercise.prompt, language: exercise.language,
        code: draft.value, local: normalizedLocal }),
      local: normalizedLocal
    };
  }
  if (exercise.type === 'open') {
    if (!Number.isSafeInteger(submission.revision) || submission.revision < 1) {
      throw new Problem(400, '请先保存开放题回答');
    }
    const draft = readState(db, version, `drafts/${question}`);
    if (draft.revision !== submission.revision || typeof draft.value !== 'string' || !draft.value.trim()) {
      throw new Problem(409, '开放题回答已变化，请重新打开题目');
    }
    const self = readState(db, version, `self/${question}`);
    const normalizedLocal = { kind: 'self', assessed: Boolean(self.value) };
    const payload = {
      version, question, kind: 'open', prompt: exercise.prompt, rubric: exercise.rubric,
      answer: draft.value, local: normalizedLocal
    };
    return {
      version, question, kind: 'open', fingerprint: feedbackFingerprint(payload),
      input: JSON.stringify({ question: exercise.prompt, rubric: exercise.rubric,
        answer: draft.value, local: normalizedLocal }),
      local: normalizedLocal
    };
  }
  const choice = submission.choice;
  if (!Number.isInteger(choice) || choice < 0 || choice >= exercise.options?.length) {
    throw new Problem(400, '选项无效');
  }
  const attempt = db.prepare(`SELECT revision, choice, correct FROM attempt
    WHERE version=? AND question=? AND revision=?`).get(version, question, submission.attempt);
  if (!attempt || attempt.choice !== choice) throw new Problem(409, '找不到对应的本地提交，请刷新题目');
  const normalizedLocal = { kind: 'objective', correct: Boolean(attempt.correct) };
  const payload = {
    version, question, kind: 'objective', prompt: exercise.prompt,
    options: exercise.options, choice, local: normalizedLocal
  };
  return {
    version, question, kind: 'objective', fingerprint: feedbackFingerprint(payload),
    input: JSON.stringify({ question: exercise.prompt, options: exercise.options,
      selected: exercise.options[choice], local: normalizedLocal }),
    local: normalizedLocal
  };
}

export function findFeedback(db, prepared, cached = true) {
  const row = db.prepare(`SELECT question, fingerprint, kind, opinion, local, created
    FROM ai_feedback WHERE version=? AND question=? AND fingerprint=?`)
    .get(prepared.version, prepared.question, prepared.fingerprint);
  return row && { ...row, local: JSON.parse(row.local), ...(cached && { cached: true }) };
}

export function saveFeedback(db, prepared, opinion) {
  db.prepare(`INSERT OR IGNORE INTO ai_feedback
    (version, question, fingerprint, kind, opinion, local, created)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(prepared.version, prepared.question, prepared.fingerprint, prepared.kind,
      opinion, JSON.stringify(prepared.local), Date.now());
  return findFeedback(db, prepared, false);
}

function readState(db, version, resource) {
  const row = db.prepare('SELECT revision, value FROM state WHERE version=? AND resource=?')
    .get(version, resource);
  return row ? { revision: row.revision, value: JSON.parse(row.value) } : { revision: 0, value: null };
}

export const rule = 'all-correct-v1';

export function stagesFor(lessons) {
  const stages = [];
  for (const lesson of lessons) {
    if (!stages.length || lesson.newStage) {
      stages.push({ number: stages.length + 1, lessons: [], questions: [] });
    }
    const stage = stages.at(-1);
    stage.lessons.push(lesson.id);
    if (lesson.exercise?.answer !== undefined) stage.questions.push(lesson.exercise.id);
  }
  return stages.length === 1 && !stages[0].questions.length ? [] : stages;
}

function assessment(db, version, lessons) {
  const stages = stagesFor(lessons);
  if (!stages.length) return { stages, attempts: [] };
  const attempts = db.prepare(`SELECT question, revision, choice, correct, submitted, stage, rule FROM attempt
    WHERE version=? ORDER BY rowid`).all(version).map(a => ({ ...a, correct: Boolean(a.correct) }));
  const correct = new Set(attempts.filter(a => a.correct).map(a => a.question));
  const passes = db.prepare('SELECT stage, passed FROM pass_record WHERE version=? AND rule=?').all(version, rule);
  let locked = false;
  for (const stage of stages) {
    stage.correct = stage.questions.filter(q => correct.has(q));
    stage.passed = passes.find(p => p.stage === stage.number)?.passed ?? null;
    stage.locked = locked;
    locked ||= !stage.passed;
  }
  return { stages, attempts };
}

export function study(db, version) {
  const { lessons, published } = versionFor(db, version);
  const { stages, attempts } = assessment(db, version, lessons);
  const locked = new Set(stages.filter(s => s.locked).flatMap(s => s.lessons));
  const tried = new Set(attempts.map(a => a.question));
  const visible = lessons.map(lesson => {
    if (locked.has(lesson.id)) return { id: lesson.id, title: lesson.title, locked: true };
    const q = lesson.exercise;
    if (q?.type === 'code' && q.cases) {
      const { cases, ...exercise } = q;
      return { ...lesson, exercise: { ...exercise, samples: cases.samples } };
    }
    if (q?.answer === undefined) return lesson;
    const { answer, explanation, ...exercise } = q;
    if (tried.has(q.id)) exercise.explanation = explanation;
    return { ...lesson, exercise: { ...exercise, graded: true } };
  });
  const progress = readState(db, version, 'progress');
  const drafts = Object.fromEntries(visible.filter(item => item.exercise).map(({ exercise }) =>
    [exercise.id, readState(db, version, `drafts/${exercise.id}`)]));
  const cited = new Set(visible.flatMap(item => Object.values(item.pdfRefs ?? {}).flat()));
  const raw = cited.size && db.prepare('SELECT pdf FROM generation_job WHERE version=?').get(version)?.pdf;
  const pdfSource = raw && JSON.parse(raw);
  const webIds = new Set(visible.flatMap(item => item.webRefs?.excerpts.map(excerpt => excerpt.id) ?? []));
  const web = webIds.size && db.prepare('SELECT web FROM generation_job WHERE version=?').get(version)?.web;
  const webExcerpts = web && JSON.parse(web).excerpts.filter(item => webIds.has(item.id))
    .map(({ id, text, truncated }) => ({ id, text, truncated }));
  const selfAssessments = Object.fromEntries(visible.filter(item => item.exercise?.type === 'open')
    .map(({ exercise }) => [exercise.id, readState(db, version, `self/${exercise.id}`)]));
  const aiFeedback = db.prepare(`SELECT question, fingerprint, kind, opinion, local, created
    FROM ai_feedback WHERE version=? ORDER BY created`).all(version).map(row => ({
      ...row, local: JSON.parse(row.local)
    }));
  return { lessons: visible, published, progress, drafts, selfAssessments, stages, attempts, aiFeedback,
    ...(pdfSource && { pdfSource: { name: pdfSource.name, pages: pdfSource.pages.filter(item => cited.has(item.page)) } }),
    ...(webExcerpts && { webExcerpts }) };
}

function checkUnlocked(db, version, lessons, ids) {
  const stages = stagesFor(lessons);
  if (stages.length < 2) return;
  const { count } = db.prepare('SELECT count(*) AS count FROM pass_record WHERE version=? AND rule=?').get(version, rule);
  if (stages.slice(count + 1).some(stage => stage.lessons.some(id => ids.includes(id)))) {
    throw new Problem(403, '请先通过上一阶段考核');
  }
}

export function codeSnapshot(db, version, question, stamp, revision) {
  const { lessons, published } = versionFor(db, version);
  if (stamp !== published) throw new Problem(410, '课程版本已变化，请重新打开');
  const lesson = lessons.find(item => item.exercise?.id === question);
  if (!lesson) throw new Problem(404, '题目不属于此课程版本');
  checkUnlocked(db, version, lessons, [lesson.id]);
  const { type, language, cases } = lesson.exercise;
  if (type !== 'code' || language !== 'c' || !cases) throw new Problem(400, '此题不支持隔离运行');
  const draft = readState(db, version, `drafts/${question}`);
  if (draft.revision !== revision) throw new Problem(409, '草稿已变化，请核对后重试');
  if (!draft.value?.trim()) throw new Problem(400, '请先保存非空的 C 代码');
  return { code: draft.value, cases };
}

export function validateStudyValue(lessons, resource, value) {
  if (resource.startsWith('self/')) {
    const lesson = lessons.find(item => item.exercise && `self/${item.exercise.id}` === resource);
    if (!lesson || lesson.exercise.type !== 'open') throw new Problem(404, '题目不属于此课程版本');
    if (typeof value !== 'boolean') throw new Problem(400, '开放题自评状态无效');
    return value;
  }
  if (resource !== 'progress') {
    const lesson = lessons.find(item => item.exercise && `drafts/${item.exercise.id}` === resource);
    if (!lesson) throw new Problem(404, '题目不属于此课程版本');
    if (lesson.exercise.type === 'code') {
      const error = codeDraftError(value);
      if (error) throw new Problem(400, error);
      return value === '' ? null : value;
    }
    if (lesson.exercise.type === 'open') {
      validateOpenDraft(value, resource);
      return value === '' ? null : value;
    }
    if (!Number.isInteger(value) || value < 0 || value >= lesson.exercise.options.length) {
      throw new Problem(400, '选项无效');
    }
    return value;
  }
  const { lesson, point, read, offset, completed = false, viewport } = value ?? {};
  const current = lessons.find(item => item.id === lesson);
  const ids = new Set(lessons.map(item => item.id));
  if (!current || !['text', 'example', 'exercise'].includes(point) || !current[point] ||
      !Array.isArray(read) || read.length > lessons.length || !read.every(id => ids.has(id)) ||
      typeof completed !== 'boolean' || (completed && new Set(read).size !== lessons.length) ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000 ||
      (viewport != null && (!Array.isArray(viewport) || viewport.length !== 2 ||
        !viewport.every(size => Number.isSafeInteger(size) && size > 0 && size <= 100_000)))) {
    throw new Problem(400, '阅读位置无效');
  }
  return { lesson, point, read: [...new Set(read)], offset, ...(completed && { completed }),
    ...(viewport !== undefined && { viewport }) };
}

export function save(db, version, resource, body) {
  if (!Number.isSafeInteger(body?.revision) || body.revision < 0) {
    throw new Problem(400, '缺少有效修订号');
  }
  return transaction(db, () => {
    const { lessons, published } = versionFor(db, version);
    if (body.published !== undefined && body.published !== published) {
      throw new Problem(410, '原课程版本已重新导入或学习记录已替换，请重新打开');
    }
    const value = validateStudyValue(lessons, resource, body.value);
    const ids = resource === 'progress' ? [value.lesson, ...value.read] :
      [lessons.find(l => l.exercise && (`drafts/${l.exercise.id}` === resource ||
        `self/${l.exercise.id}` === resource)).id];
    checkUnlocked(db, version, lessons, ids);
    const current = readState(db, version, resource);
    if (current.revision !== body.revision) {
      throw new Problem(409, '另一个窗口已保存了不同的版本', current);
    }
    trackRecordChange(db, version, resource, current.value, value);
    const revision = current.revision + 1;
    db.prepare(`INSERT INTO state VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(version, resource) DO UPDATE SET
      revision=excluded.revision, value=excluded.value, updated=excluded.updated`)
      .run(version, resource, revision, JSON.stringify(value), Date.now());
    return { revision, value };
  });
}

export function submit(db, version, question, body) {
  fields(body, '提交答案', ['published', 'revision', 'choice']);
  const { revision, choice } = body;
  if (!Number.isSafeInteger(revision) || revision < 1) invalid('提交答案', '请先保存草稿');
  return transaction(db, () => {
    const { lessons, published } = versionFor(db, version);
    if (body.published !== published) throw new Problem(410, '原课程版本已重新导入或学习记录已替换，请重新打开');
    const resource = `drafts/${question}`;
    validateStudyValue(lessons, resource, choice);
    const { stages } = assessment(db, version, lessons);
    const stage = stages.find(s => s.questions.includes(question));
    if (!stage) throw new Problem(400, '此题没有标准答案，不能提交');
    if (stage.locked) throw new Problem(403, '请先通过上一阶段考核');
    const draft = readState(db, version, resource);
    // Replaying a lost response is safe only for the exact draft just consumed.
    if (draft.revision === revision + 1 && draft.value === null &&
        db.prepare('SELECT 1 FROM attempt WHERE version=? AND question=? AND revision=? AND choice=?')
          .get(version, question, revision, choice)) return study(db, version);
    if (draft.revision !== revision || draft.value !== choice) {
      throw new Problem(409, '草稿已变化，请重新打开课程核对后再提交');
    }
    const { exercise } = lessons.find(l => l.exercise?.id === question);
    const correct = choice === exercise.answer;
    const now = Date.now();
    const { count } = db.prepare('SELECT count(*) AS count FROM attempt WHERE version=?').get(version);
    db.prepare(`INSERT INTO attempt (version, question, revision, choice, correct, submitted, stage, rule, event, sequence)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(version, question, revision, choice, Number(correct), now, stage.number, rule, randomUUID(), count + 1);
    trackRecordChange(db, version, resource, draft.value, null);
    db.prepare(`UPDATE state SET revision=revision+1, value='null', updated=? WHERE version=? AND resource=?`)
      .run(now, version, resource);
    if (correct && !stage.passed && stage.questions.every(q => q === question || stage.correct.includes(q))) {
      db.prepare('INSERT INTO pass_record VALUES (?, ?, ?, ?)').run(version, stage.number, now, rule);
    }
    return study(db, version);
  });
}
