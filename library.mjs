import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { trackRecordChange } from './learning-sync.mjs';
import { codeCaseLimits, codeDraftError, codeLanguages, validCodeCaseText } from './public/code-draft.js';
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
  for (const name of ['samples', 'hidden']) {
    const limit = codeCaseLimits[name];
    if (!Array.isArray(cases[name]) || cases[name].length < 1 || cases[name].length > limit)
      invalid(`${path}.${name}`, `需要 1 至 ${limit} 组用例`);
    for (const [i, item] of cases[name].entries()) {
      const at = `${path}.${name}[${i}]`;
      fields(item, at, ['input', 'output']);
      for (const value of [item.input, item.output]) {
        if (!validCodeCaseText(value))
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

function embeddedCourses() {
  const directory = new URL('./courses/embedded/', import.meta.url);
  return readdirSync(directory, { withFileTypes: true })
    .filter(item => item.isFile() && item.name.endsWith('.json') && item.name !== 'routes.json')
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(item => JSON.parse(readFileSync(new URL(item.name, directory))));
}

function embeddedRoutes() {
  return JSON.parse(readFileSync(new URL('./courses/embedded/routes.json', import.meta.url)));
}

function seedEmbeddedCourses(db) {
  const existing = new Set(db.prepare('SELECT id FROM course_version').all().map(item => item.id));
  const courses = embeddedCourses().filter(item => !existing.has(item.version));
  for (let i = 0; i < courses.length; i += 20) {
    insertCourses(db, courses.slice(i, i + 20).map((item, index) =>
      validateCourse(item, `内置课程 ${i + index + 1}`)), 'builtin');
  }
}

function seedEmbeddedRoutes(db) {
  const pack = embeddedRoutes();
  fields(pack, '内置路线包', ['format', 'schema', 'routes']);
  if (pack.format !== routeFormat || pack.schema !== routeSchema) {
    throw new Problem(400, '内置路线包格式或版本无效');
  }
  const existing = new Set(db.prepare('SELECT id FROM route').all().map(item => item.id));
  const insertRoute = db.prepare('INSERT INTO route VALUES (?, ?, ?, ?)');
  const insertStep = db.prepare('INSERT INTO route_step VALUES (?, ?, ?, ?)');
  for (const [index, item] of pack.routes.entries()) {
    if (existing.has(item.id)) continue;
    const title = text(item.title, `内置路线 ${index + 1}.title`, 100).trim();
    const steps = routeStepRows(db, item.steps, `内置路线 ${index + 1}.`);
    insertRoute.run(item.id, title, Number(item.active ?? true), 1);
    steps.forEach(({ version, requirement }, position) =>
      insertStep.run(item.id, position, version, requirement));
    existing.add(item.id);
  }
}

function seedEmbeddedContent(db) {
  if (db.prepare("SELECT 1 FROM seed_state WHERE name='embedded-2.0'").get()) return;
  seedEmbeddedCourses(db);
  seedEmbeddedRoutes(db);
  db.prepare('INSERT INTO seed_state VALUES (?)').run('embedded-2.0');
}

export function openLibrary(file, demo, { seed = false } = {}) {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=2000');
    transaction(db, () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS library (kind TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS seed_state (name TEXT PRIMARY KEY);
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
        CREATE TABLE IF NOT EXISTS note (
          id TEXT PRIMARY KEY,
          version TEXT NOT NULL REFERENCES course_version(id) ON DELETE CASCADE,
          lesson TEXT NOT NULL,
          point TEXT NOT NULL,
          quote TEXT NOT NULL,
          body TEXT NOT NULL,
          content TEXT,
          revision INTEGER NOT NULL,
          created INTEGER NOT NULL,
          updated INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS note_version ON note(version, updated);
        CREATE TABLE IF NOT EXISTS bookmark (
          version TEXT NOT NULL REFERENCES course_version(id) ON DELETE CASCADE,
          lesson TEXT NOT NULL,
          point TEXT NOT NULL,
          quote TEXT NOT NULL,
          created INTEGER NOT NULL,
          PRIMARY KEY (version, lesson, point)
        );
        CREATE INDEX IF NOT EXISTS bookmark_version ON bookmark(version, created);
        CREATE TABLE IF NOT EXISTS review_card (
          version TEXT NOT NULL REFERENCES course_version(id) ON DELETE CASCADE,
          question TEXT NOT NULL,
          phase TEXT NOT NULL,
          first_mastered INTEGER,
          last_reviewed INTEGER,
          interval INTEGER NOT NULL,
          due INTEGER NOT NULL,
          reviews INTEGER NOT NULL,
          PRIMARY KEY (version, question)
        );
        CREATE INDEX IF NOT EXISTS review_due ON review_card(due, version);
        CREATE TABLE IF NOT EXISTS review_attempt (
          version TEXT NOT NULL REFERENCES course_version(id) ON DELETE CASCADE,
          question TEXT NOT NULL,
          choice INTEGER NOT NULL,
          correct INTEGER NOT NULL,
          phase TEXT NOT NULL,
          reviewed INTEGER NOT NULL,
          interval INTEGER NOT NULL,
          due INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS review_attempt_version ON review_attempt(version, reviewed);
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
      if (!db.prepare("SELECT 1 FROM pragma_table_info('note') WHERE name='content'").get()) {
        db.exec('ALTER TABLE note ADD COLUMN content TEXT');
      }
      if (!db.prepare('SELECT 1 FROM record_replica WHERE id=1').get()) {
        db.prepare('INSERT INTO record_replica VALUES (1, ?)').run(randomUUID());
      }
      const kind = demo ? 'demo' : 'personal';
      const existing = db.prepare('SELECT kind FROM library').get();
      if (existing && existing.kind !== kind) throw new Error('学习库类型不匹配');
      if (existing) {
        if (seed && !demo) seedEmbeddedContent(db);
        return;
      }
      db.prepare('INSERT INTO library VALUES (?)').run(kind);
      if (demo) {
        const courses = JSON.parse(readFileSync(new URL('./tests/fixtures/courses.json', import.meta.url)));
        insertCourses(db, validateBatch(courses), 'demo');
      } else if (seed) {
        seedEmbeddedContent(db);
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
      (SELECT coalesce(sum(revision), 0) FROM state WHERE version=v.id) +
      (SELECT coalesce(sum(revision), 0) FROM note WHERE version=v.id) +
      (SELECT count(*) FROM bookmark WHERE version=v.id) +
      (SELECT coalesce(sum(reviews), 0) FROM review_card WHERE version=v.id) +
      (SELECT count(*) FROM review_attempt WHERE version=v.id) AS changes,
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
    const clearNotes = db.prepare('DELETE FROM note WHERE version=?');
    const clearBookmarks = db.prepare('DELETE FROM bookmark WHERE version=?');
    const clearReviewCards = db.prepare('DELETE FROM review_card WHERE version=?');
    const clearReviewAttempts = db.prepare('DELETE FROM review_attempt WHERE version=?');
    const clearPublication = db.prepare('DELETE FROM publication WHERE version=?');
    const remove = db.prepare('DELETE FROM course_version WHERE course=? AND id=?');
    for (const { id } of selected) {
      clearPasses.run(id);
      clearAttempts.run(id);
      clearState.run(id);
      clearFeedback.run(id);
      clearNotes.run(id);
      clearBookmarks.run(id);
      clearReviewCards.run(id);
      clearReviewAttempts.run(id);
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

const routeFormat = 'l-up-routes';
const routeSchema = 1;

function routeStepRows(db, steps, path = '路线') {
  if (!Array.isArray(steps) || !steps.length || steps.length > 100) {
    invalid(path, '请选择 1 至 100 个课程版本');
  }
  const used = new Set();
  return steps.map((item, i) => {
    const at = `${path}第 ${i + 1} 步`;
    fields(item, at, ['version', 'published', 'requirement']);
    identifier(item.version, `${at}.version`, used);
    const { lessons, published } = versionFor(db, item.version);
    if (item.published !== undefined && published !== item.published) {
      throw new Problem(409, `${at}课程版本已变化，请刷新后重新选择`);
    }
    const required = stagesFor(lessons).length ? 'assessment' : 'reading';
    if (item.requirement !== required) {
      invalid(at, required === 'assessment' ? '须通过全部阶段考核' : '请确认以完成阅读为条件');
    }
    return { version: item.version, requirement: required, published };
  });
}

export function routesExport(db) {
  const rows = db.prepare('SELECT id, title, active, revision FROM route ORDER BY rowid').all();
  const steps = db.prepare('SELECT route, position, version, requirement FROM route_step ORDER BY route, position');
  const courses = new Map(listCourses(db).map(item => [item.id, item]));
  return {
    format: routeFormat,
    schema: routeSchema,
    routes: rows.map(row => ({
      id: row.id,
      title: row.title,
      active: Boolean(row.active),
      revision: row.revision,
      steps: steps.all().filter(item => item.route === row.id).map(item => ({
        version: item.version,
        requirement: item.requirement,
        published: courses.get(item.version)?.published
      }))
    }))
  };
}

export function routesImport(db, body) {
  fields(body, '路线包', ['format', 'schema', 'routes']);
  if (body.format !== routeFormat || body.schema !== routeSchema) {
    invalid('路线包', '不支持的路线包格式或版本');
  }
  if (!Array.isArray(body.routes) || !body.routes.length || body.routes.length > 100) {
    invalid('路线包.routes', '需要 1 至 100 条路线');
  }
  return transaction(db, () => {
    const insertRoute = db.prepare('INSERT INTO route VALUES (?, ?, ?, ?)');
    const insertStep = db.prepare('INSERT INTO route_step VALUES (?, ?, ?, ?)');
    const existing = new Map(db.prepare('SELECT id, title, active, revision FROM route').all()
      .map(item => [item.id, item]));
    const imported = [];
    const skipped = [];
    for (const [index, item] of body.routes.entries()) {
      const path = `路线 ${index + 1}`;
      fields(item, path, ['id', 'title', 'active', 'revision', 'steps']);
      const title = text(item.title, `${path}.title`, 100).trim();
      if (item.active !== undefined && typeof item.active !== 'boolean') invalid(`${path}.active`, '需要布尔值');
      const normalized = routeStepRows(db, item.steps, `${path}.`);
      const originalId = item.id;
      if (originalId !== undefined &&
          (typeof originalId !== 'string' || !/^[\da-f-]{36}$/.test(originalId))) {
        invalid(`${path}.id`, '路线 ID 无效');
      }
      const routeId = originalId && !existing.has(originalId) ? originalId : randomUUID();
      if (originalId && existing.has(originalId)) {
        const current = existing.get(originalId);
        const currentSteps = db.prepare('SELECT version, requirement FROM route_step WHERE route=? ORDER BY position')
          .all(originalId);
        const same = current.title === title && Boolean(current.active) === (item.active ?? true) &&
          JSON.stringify(currentSteps) === JSON.stringify(normalized.map(({ version, requirement }) => ({ version, requirement })));
        if (same) {
          skipped.push(originalId);
          continue;
        }
      }
      insertRoute.run(routeId, title, Number(item.active ?? true), 1);
      normalized.forEach(({ version, requirement }, position) =>
        insertStep.run(routeId, position, version, requirement));
      imported.push(routeId);
      existing.set(routeId, { title, active: Number(item.active ?? true), revision: 1 });
    }
    return { imported, skipped };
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

const studyPoints = new Set(['text', 'example', 'exercise']);

function anchorFor(lessons, lessonId, point, quote) {
  const lesson = lessons.find(item => item.id === lessonId);
  if (!lesson || !studyPoints.has(point)) throw new Problem(400, '原文定位无效');
  const source = point === 'exercise' ? lesson.exercise?.prompt : lesson[point];
  if (typeof source !== 'string' || !source.trim()) throw new Problem(400, '该小节没有可定位的原文');
  if (quote !== undefined) {
    if (typeof quote !== 'string' || !quote.trim() || !quote.isWellFormed() ||
        quote.includes('\0') || [...quote].length > 240 || !source.includes(quote)) {
      throw new Problem(400, '原文摘录必须来自所选区域');
    }
  }
  const excerpt = quote ?? [...source].slice(0, 240).join('');
  return { lesson, point, quote: excerpt, source };
}

function anchorPayload(lessons, row) {
  const { lesson, point, quote } = anchorFor(lessons, row.lesson, row.point, row.quote);
  return { id: row.id, lesson: lesson.id, lessonTitle: lesson.title, point, quote,
    ...(row.body !== undefined && {
      body: row.body,
      content: row.content ? JSON.parse(row.content) : noteDocumentFromText(row.body)
    }), revision: row.revision,
    created: row.created, updated: row.updated ?? row.created };
}

function notesFor(db, version, lessons) {
  return db.prepare(`SELECT id, lesson, point, quote, body, content, revision, created, updated
    FROM note WHERE version=? ORDER BY updated DESC, rowid DESC`).all(version)
    .map(row => anchorPayload(lessons, row));
}

function bookmarksFor(db, version, lessons) {
  return db.prepare(`SELECT lesson, point, quote, created
    FROM bookmark WHERE version=? ORDER BY created DESC, rowid DESC`).all(version)
    .map(row => anchorPayload(lessons, row));
}

function attemptsFor(db) {
  return db.prepare(`SELECT a.rowid, a.version, a.question, a.revision, a.choice, a.correct,
      a.submitted, a.stage, a.rule, v.course, v.title, v.lessons
    FROM attempt a JOIN course_version v ON v.id=a.version
    ORDER BY a.submitted DESC, a.rowid DESC`).all().map(row => {
      const lessons = JSON.parse(row.lessons);
      const lesson = lessons.find(item => item.exercise?.id === row.question);
      const { lessons: ignored, ...item } = row;
      return { ...item, correct: Boolean(item.correct), lesson: lesson?.id ?? null,
        lessonTitle: lesson?.title ?? '已删除小节', prompt: lesson?.exercise?.prompt ?? '' };
    });
}

function mistakesFor(db) {
  const attempts = attemptsFor(db);
  const grouped = new Map();
  for (const attempt of attempts) {
    const key = `${attempt.version}\0${attempt.question}`;
    const current = grouped.get(key) ?? { ...attempt, wrongCount: 0, attempts: [] };
    current.attempts.push(attempt);
    if (!attempt.correct) current.wrongCount++;
    grouped.set(key, current);
  }
  return [...grouped.values()].filter(item => item.attempts[0] && !item.attempts[0].correct)
    .map(({ attempts, ...item }) => ({ ...item, latest: attempts[0] }));
}

function organizedAnchors(db, courses) {
  const notes = [];
  const bookmarks = [];
  for (const course of courses) {
    const { lessons } = versionFor(db, course.id);
    notes.push(...notesFor(db, course.id, lessons).map(item => ({
      ...item, version: course.id, course: course.course, title: course.title
    })));
    bookmarks.push(...bookmarksFor(db, course.id, lessons).map(item => ({
      ...item, version: course.id, course: course.course, title: course.title
    })));
  }
  return { notes, bookmarks };
}

export function organize(db) {
  const courses = listCourses(db);
  const byVersion = new Map(courses.map(item => [item.id, item]));
  return { ...organizedAnchors(db, courses), mistakes: mistakesFor(db), submissions: attemptsFor(db).map(item => {
    const course = byVersion.get(item.version);
    return { ...item, versionTitle: course?.title ?? item.title };
  }) };
}

function htmlEscape(value) {
  return String(value).replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function noteInlineHtml(children) {
  return children.map(child => {
    let html = htmlEscape(child.text).replace(/\n/g, '<br>');
    if (child.marks?.includes('highlight')) html = `<mark>${html}</mark>`;
    if (child.marks?.includes('italic')) html = `<em>${html}</em>`;
    if (child.marks?.includes('bold')) html = `<strong>${html}</strong>`;
    return html;
  }).join('');
}

function noteDocumentHtml(document) {
  const { blocks } = document;
  const output = [];
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (block.type === 'list-item') {
      const tag = block.ordered ? 'ol' : 'ul';
      const items = [];
      while (index < blocks.length && blocks[index].type === 'list-item' &&
          blocks[index].ordered === block.ordered) {
        items.push(`<li>${noteInlineHtml(blocks[index].children)}</li>`);
        index++;
      }
      index--;
      output.push(`<${tag}>${items.join('')}</${tag}>`);
    } else if (block.type === 'heading') {
      output.push(`<h${block.level}>${noteInlineHtml(block.children)}</h${block.level}>`);
    } else {
      output.push(`<p>${noteInlineHtml(block.children)}</p>`);
    }
  }
  return output.join('');
}

export function notesExport(db) {
  const { notes, bookmarks } = organizedAnchors(db,
    db.prepare('SELECT id, course, title FROM course_version ORDER BY title, id').all());
  const groups = new Map();
  for (const note of notes) {
    if (!groups.has(note.version)) groups.set(note.version, { title: note.title, version: note.version, lessons: new Map() });
    const lessons = groups.get(note.version).lessons;
    if (!lessons.has(note.lesson)) lessons.set(note.lesson, []);
    lessons.get(note.lesson).push(note);
  }
  const pointLabel = point => ({ text: '正文', example: '示例', exercise: '练习' }[point] ?? point);
  const noteSections = [...groups.values()].map(group => `
    <section class="course">
      <h2>${htmlEscape(group.title)}</h2>
      <p class="version">课程版本：${htmlEscape(group.version)}</p>
      ${[...group.lessons.values()].map(lesson => `<section class="lesson">
        <h3>${htmlEscape(lesson[0].lessonTitle)}</h3>
        ${lesson.map(note => `
        <article class="note">
          <p class="meta">原文 · ${htmlEscape(pointLabel(note.point))}</p>
          <blockquote>${htmlEscape(note.quote)}</blockquote>
          <div class="note-body">${noteDocumentHtml(note.content)}</div>
          <p class="meta">更新于 ${htmlEscape(new Date(note.updated).toLocaleString('zh-CN', { hour12: false }))}</p>
        </article>`).join('')}
      </section>`).join('')}
    </section>`).join('');
  const bookmarkSection = bookmarks.length ? `
    <section class="bookmarks">
      <h2>收藏原文</h2>
      ${bookmarks.map(item => `<article class="bookmark">
        <h3>${htmlEscape(item.title)} · ${htmlEscape(item.lessonTitle)}</h3>
        <p class="meta">版本 ${htmlEscape(item.version)} · ${htmlEscape(pointLabel(item.point))}</p>
        <blockquote>${htmlEscape(item.quote)}</blockquote>
      </article>`).join('')}
    </section>` : '';
  const empty = !notes.length && !bookmarks.length ?
    '<p class="empty">还没有可导出的笔记或收藏。</p>' : '';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>L-UP 学习笔记</title>
<style>
  :root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #19322f; background: #f5f8f6; }
  body { max-width: 860px; margin: 0 auto; padding: 48px 28px 72px; line-height: 1.75; overflow-wrap: anywhere; background: #fff; }
  h1 { margin: 0 0 8px; font-size: 32px; letter-spacing: 0; }
  .generated { color: #667b76; margin: 0 0 36px; font-size: 14px; }
  .course, .bookmarks { border-top: 2px solid #d8e4df; padding-top: 24px; margin-top: 30px; }
  h2 { margin: 0; font-size: 24px; letter-spacing: 0; }
  h3 { margin: 18px 0 8px; font-size: 18px; letter-spacing: 0; }
  .version, .meta { color: #667b76; font-size: 13px; margin: 2px 0 10px; }
  .note, .bookmark { margin: 16px 0 24px; }
  blockquote { margin: 10px 0 16px; padding: 10px 16px; border-left: 4px solid #49a88f; background: #eef8f3; color: #536b65; white-space: pre-wrap; }
  .note-body { white-space: pre-wrap; }
  .note-body p { margin: 10px 0; }
  .note-body h1, .note-body h2, .note-body h3 { margin: 16px 0 8px; }
  .note-body ul, .note-body ol { margin: 10px 0; padding-left: 26px; }
  mark { background: #fff0a8; padding: 0 .12em; }
  .empty { color: #667b76; }
  @media print { body { max-width: none; padding: 0; } h2, h3, .meta { break-after: avoid; } mark { print-color-adjust: exact; } }
</style></head><body>
<h1>L-UP 学习笔记</h1>
<p class="generated">导出时间：${htmlEscape(new Date().toLocaleString('zh-CN', { hour12: false }))}</p>
${empty}${noteSections}${bookmarkSection}
</body></html>`;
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
  const notes = notesFor(db, version, lessons);
  const bookmarks = bookmarksFor(db, version, lessons);
  const mistakes = mistakesFor(db).filter(item => item.version === version);
  return { lessons: visible, published, progress, drafts, selfAssessments, stages, attempts, aiFeedback,
    notes, bookmarks, mistakes,
    ...(pdfSource && { pdfSource: { name: pdfSource.name, pages: pdfSource.pages.filter(item => cited.has(item.page)),
      ...(pdfSource.figure && cited.has(pdfSource.figure.page) ? { figure: pdfFigureInfo(pdfSource.figure) } : {}) } }),
    ...(webExcerpts && { webExcerpts }) };
}

function pdfFigureInfo({ page, png }) {
  const header = Buffer.from(png.slice(0, 32), 'base64');
  return { page, width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

export function pdfFigure(db, version) {
  const row = db.prepare(`SELECT json_extract(pdf, '$.figure.png') AS png
    FROM generation_job WHERE version=? AND pdf IS NOT NULL`).get(version);
  if (!row?.png) throw new Problem(404, '此版本没有本机图表');
  return Buffer.from(row.png, 'base64');
}

function requirePublished(db, version, published) {
  const { lessons, published: current } = versionFor(db, version);
  if (!Number.isSafeInteger(published) || published !== current) {
    throw new Problem(410, '原课程版本已重新导入或学习记录已替换，请重新打开');
  }
  return { lessons, published: current };
}

const noteMarks = new Set(['bold', 'italic', 'highlight']);

function noteDocumentFromText(value) {
  const lines = value.replace(/\r\n?/g, '\n').split('\n');
  return {
    version: 1,
    blocks: (lines.length > 200 ? [lines.join('\n')] : lines)
      .map(text => ({ type: 'paragraph', children: [{ text, marks: [] }] }))
  };
}

function noteDocument(value, path = '笔记.content') {
  fields(value, path, ['version', 'blocks']);
  if (value.version !== 1 || !Array.isArray(value.blocks) || value.blocks.length < 1 || value.blocks.length > 200) {
    invalid(path, '格式版本或段落数量无效');
  }
  let total = 0;
  const blocks = value.blocks.map((block, index) => {
    const at = `${path}.blocks[${index}]`;
    if (!block || typeof block !== 'object' || Array.isArray(block) ||
        !['paragraph', 'heading', 'list-item'].includes(block.type)) {
      invalid(at, '段落类型无效');
    }
    const allowed = block.type === 'heading' ? ['type', 'level', 'children'] :
      block.type === 'list-item' ? ['type', 'ordered', 'children'] : ['type', 'children'];
    fields(block, at, allowed);
    if (block.type === 'heading' && ![1, 2, 3].includes(block.level)) invalid(`${at}.level`, '标题级别无效');
    if (block.type === 'list-item' && typeof block.ordered !== 'boolean') invalid(`${at}.ordered`, '列表类型无效');
    if (!Array.isArray(block.children) || block.children.length < 1 || block.children.length > 100) {
      invalid(`${at}.children`, '内联内容无效');
    }
    const children = block.children.map((child, childIndex) => {
      const childAt = `${at}.children[${childIndex}]`;
      fields(child, childAt, ['text', 'marks']);
      if (typeof child.text !== 'string' || !child.text.isWellFormed() || child.text.includes('\0') ||
          [...child.text].length > 4000) invalid(`${childAt}.text`, '文本无效');
      if (child.marks !== undefined &&
          (!Array.isArray(child.marks) || child.marks.some(mark => !noteMarks.has(mark)))) {
        invalid(`${childAt}.marks`, '标记无效');
      }
      total += [...child.text].length;
      return { text: child.text, marks: [...new Set(child.marks ?? [])] };
    });
    return block.type === 'heading' ? { type: block.type, level: block.level, children } :
      block.type === 'list-item' ? { type: block.type, ordered: block.ordered, children } :
        { type: block.type, children };
  });
  if (!total || total > 4000 || !blocks.some(block =>
      block.children.some(child => child.text.trim()))) {
    invalid(path, '笔记需要有效文本，最多 4000 个字符');
  }
  return { version: 1, blocks };
}

function notePlainText(document) {
  return document.blocks.map(block => block.children.map(child => child.text).join('')).join('\n');
}

function noteBody(value) {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0') ||
      !value.trim() || [...value].length > 4000) {
    throw new Problem(400, '笔记需要有效文本，最多 4000 个字符');
  }
  return value;
}

function noteValue(body) {
  if (body.content === undefined) return { value: noteBody(body.body), serialized: null };
  const document = noteDocument(body.content);
  const value = notePlainText(document);
  noteBody(value);
  return { value, serialized: JSON.stringify(document) };
}

export function saveNote(db, version, body, id = null) {
  fields(body, '笔记', id ? ['published', 'revision', 'body', 'content'] :
    ['published', 'lesson', 'point', 'quote', 'body', 'content']);
  return transaction(db, () => {
    const { lessons } = requirePublished(db, version, body.published);
    const now = Date.now();
    if (id) {
      const current = db.prepare(`SELECT id, version, lesson, point, quote, body, content, revision, created, updated
        FROM note WHERE id=? AND version=?`).get(id, version);
      if (!current) throw new Problem(404, '笔记不存在');
      if (!Number.isSafeInteger(body.revision) || body.revision !== current.revision) {
        throw new Problem(409, '笔记已变化，请重新打开后再保存');
      }
      checkUnlocked(db, version, lessons, [current.lesson]);
      const next = noteValue(body);
      db.prepare('UPDATE note SET body=?, content=?, revision=revision+1, updated=? WHERE id=?')
        .run(next.value, next.serialized, now, id);
      return anchorPayload(lessons, {
        ...current, body: next.value, content: next.serialized,
        revision: current.revision + 1, updated: now
      });
    }
    const { lesson, point, quote } = anchorFor(lessons, body.lesson, body.point, body.quote);
    checkUnlocked(db, version, lessons, [lesson.id]);
    const next = noteValue(body);
    const noteId = randomUUID();
    db.prepare(`INSERT INTO note
      (id, version, lesson, point, quote, body, content, revision, created, updated)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
      .run(noteId, version, lesson.id, point, quote, next.value, next.serialized, now, now);
    return anchorPayload(lessons, {
      id: noteId, lesson: lesson.id, point, quote, body: next.value, content: next.serialized,
      revision: 1, created: now, updated: now
    });
  });
}

export function deleteNote(db, version, id, body) {
  fields(body, '删除笔记', ['published', 'revision']);
  return transaction(db, () => {
    requirePublished(db, version, body.published);
    const current = db.prepare('SELECT revision FROM note WHERE id=? AND version=?').get(id, version);
    if (!current) throw new Problem(404, '笔记不存在');
    if (current.revision !== body.revision) throw new Problem(409, '笔记已变化，请刷新后再删除');
    db.prepare('DELETE FROM note WHERE id=? AND version=?').run(id, version);
    return { deleted: id };
  });
}

export function setBookmark(db, version, body) {
  fields(body, '收藏', ['published', 'lesson', 'point', 'quote']);
  return transaction(db, () => {
    const { lessons } = requirePublished(db, version, body.published);
    const { lesson, point, quote } = anchorFor(lessons, body.lesson, body.point, body.quote);
    checkUnlocked(db, version, lessons, [lesson.id]);
    const now = Date.now();
    db.prepare(`INSERT INTO bookmark (version, lesson, point, quote, created)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(version, lesson, point) DO UPDATE SET quote=excluded.quote`)
      .run(version, lesson.id, point, quote, now);
    return anchorPayload(lessons, { lesson: lesson.id, point, quote, created: now });
  });
}

export function removeBookmark(db, version, body) {
  fields(body, '取消收藏', ['published', 'lesson', 'point']);
  return transaction(db, () => {
    const { lessons } = requirePublished(db, version, body.published);
    anchorFor(lessons, body.lesson, body.point);
    db.prepare('DELETE FROM bookmark WHERE version=? AND lesson=? AND point=?')
      .run(version, body.lesson, body.point);
    return { deleted: true };
  });
}

const reviewDay = 24 * 60 * 60 * 1000;
const reviewAgain = 10 * 60 * 1000;
const reviewMax = 180 * reviewDay;

function reviewMeta(db, version) {
  const row = db.prepare(`SELECT v.course, v.title, pub.published
    FROM course_version v JOIN publication pub ON pub.version=v.id WHERE v.id=?`).get(version);
  if (!row) throw new Problem(404, '找不到课程版本');
  return { version, ...row };
}

function reviewUnlockedLessons(db, version, lessons) {
  const stages = stagesFor(lessons);
  if (!stages.length) return new Set(lessons.map(lesson => lesson.id));
  const passed = new Set(db.prepare(`SELECT stage FROM pass_record
    WHERE version=? AND rule=?`).all(version, rule).map(row => row.stage));
  const unlocked = new Set();
  let locked = false;
  for (const stage of stages) {
    if (locked) continue;
    stage.lessons.forEach(id => unlocked.add(id));
    locked ||= !passed.has(stage.number);
  }
  return unlocked;
}

function reviewPayload(meta, lesson, card, now) {
  return {
    version: meta.version, course: meta.course, title: meta.title, published: meta.published,
    question: lesson.exercise.id, lesson: lesson.id, lessonTitle: lesson.title,
    prompt: lesson.exercise.prompt, options: lesson.exercise.options,
    phase: card?.phase ?? 'initial', reviews: card?.reviews ?? 0,
    firstMastered: card?.first_mastered ?? null, lastReviewed: card?.last_reviewed ?? null,
    due: card?.due ?? now
  };
}

export function reviewDue(db, now = Date.now()) {
  const rows = db.prepare(`SELECT v.id AS version, v.course, v.title, v.lessons, pub.published
    FROM course_version v JOIN publication pub ON pub.version=v.id ORDER BY v.rowid`).all();
  const due = [];
  for (const row of rows) {
    const lessons = JSON.parse(row.lessons);
    const unlocked = reviewUnlockedLessons(db, row.version, lessons);
    const cards = new Map(db.prepare(`SELECT question, phase, first_mastered, last_reviewed,
      interval, due, reviews FROM review_card WHERE version=?`).all(row.version)
      .map(card => [card.question, card]));
    const meta = { version: row.version, course: row.course, title: row.title, published: row.published };
    for (const lesson of lessons) {
      const exercise = lesson.exercise;
      if (exercise?.answer === undefined || !unlocked.has(lesson.id)) continue;
      const card = cards.get(exercise.id);
      if ((card?.due ?? now) > now) continue;
      due.push(reviewPayload(meta, lesson, card, now));
    }
  }
  return due.sort((a, b) => a.due - b.due || a.title.localeCompare(b.title) ||
    a.lessonTitle.localeCompare(b.lessonTitle) || a.question.localeCompare(b.question));
}

export function reviewHistory(db) {
  return db.prepare(`SELECT r.rowid, r.version, r.question, r.choice, r.correct, r.phase,
      r.reviewed, r.interval, r.due, v.course, v.title, v.lessons
    FROM review_attempt r JOIN course_version v ON v.id=r.version
    ORDER BY r.reviewed DESC, r.rowid DESC`).all().map(row => {
    const lessons = JSON.parse(row.lessons);
    const lesson = lessons.find(item => item.exercise?.id === row.question);
    const exercise = lesson?.exercise;
    const { lessons: ignored, ...item } = row;
    return {
      ...item, correct: Boolean(item.correct), lesson: lesson?.id ?? null,
      lessonTitle: lesson?.title ?? '已删除小节', prompt: exercise?.prompt ?? '',
      ...(exercise?.options && { options: exercise.options }),
      ...(exercise?.answer !== undefined && { answer: exercise.answer }),
    };
  });
}

export function submitReview(db, version, question, body) {
  fields(body, '复习作答', ['published', 'choice']);
  if (!Number.isSafeInteger(body.published) || body.published < 1) {
    invalid('复习作答.published', '缺少有效课程版本标识');
  }
  if (!Number.isInteger(body.choice)) invalid('复习作答.choice', '选项无效');
  return transaction(db, () => {
    const { lessons, published } = requirePublished(db, version, body.published);
    const lesson = lessons.find(item => item.exercise?.id === question);
    const exercise = lesson?.exercise;
    if (!lesson || exercise?.answer === undefined || exercise.type === 'open' || exercise.type === 'code') {
      throw new Problem(400, '此题不支持复习');
    }
    if (body.choice < 0 || body.choice >= exercise.options.length) {
      throw new Problem(400, '选项无效');
    }
    checkUnlocked(db, version, lessons, [lesson.id]);
    const now = Date.now();
    const card = db.prepare(`SELECT phase, first_mastered, last_reviewed, interval, due, reviews
      FROM review_card WHERE version=? AND question=?`).get(version, question);
    if (card && card.due > now) throw new Problem(409, '该知识点尚未到复习时间');
    const phase = card?.phase === 'delayed' ? 'delayed' : 'initial';
    const correct = body.choice === exercise.answer;
    const nextPhase = correct && phase === 'initial' ? 'delayed' : phase;
    const firstMastered = card?.first_mastered ?? (correct ? now : null);
    const interval = correct
      ? phase === 'initial' ? reviewDay :
        Math.min(reviewMax, Math.max(reviewDay, card?.interval || reviewDay) * 2)
      : reviewAgain;
    const due = now + interval;
    const reviews = (card?.reviews ?? 0) + 1;
    db.prepare(`INSERT INTO review_attempt
      (version, question, choice, correct, phase, reviewed, interval, due)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(version, question, body.choice, Number(correct), phase, now, interval, due);
    db.prepare(`INSERT INTO review_card
      (version, question, phase, first_mastered, last_reviewed, interval, due, reviews)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(version, question) DO UPDATE SET
        phase=excluded.phase, first_mastered=excluded.first_mastered,
        last_reviewed=excluded.last_reviewed, interval=excluded.interval,
        due=excluded.due, reviews=excluded.reviews`)
      .run(version, question, nextPhase, firstMastered, now, interval, due, reviews);
    const meta = reviewMeta(db, version);
    return {
      ...reviewPayload(meta, lesson, {
        phase: nextPhase, first_mastered: firstMastered, last_reviewed: now,
        interval, due, reviews
      }, now),
      reviewed: now, phase, nextPhase, choice: body.choice, correct,
      answer: exercise.answer, explanation: exercise.explanation ?? null,
      interval, due, firstMastered
    };
  });
}

export function reviewItems(db) {
  return mistakesFor(db);
}

function checkUnlocked(db, version, lessons, ids) {
  const stages = stagesFor(lessons);
  if (stages.length < 2) return;
  const { count } = db.prepare('SELECT count(*) AS count FROM pass_record WHERE version=? AND rule=?').get(version, rule);
  if (stages.slice(count + 1).some(stage => stage.lessons.some(id => ids.includes(id)))) {
    throw new Problem(403, '请先通过上一阶段考核');
  }
}

export function codeSnapshot(db, version, question, stamp, revision, requireCases = true) {
  const { lessons, published } = versionFor(db, version);
  if (stamp !== published) throw new Problem(410, '课程版本已变化，请重新打开');
  const lesson = lessons.find(item => item.exercise?.id === question);
  if (!lesson) throw new Problem(404, '题目不属于此课程版本');
  checkUnlocked(db, version, lessons, [lesson.id]);
  const { type, language, cases } = lesson.exercise;
  if (type !== 'code') throw new Problem(400, '此题不支持隔离运行');
  if (requireCases && !cases) throw new Problem(400, '此题没有配置判题用例');
  const draft = readState(db, version, `drafts/${question}`);
  if (draft.revision !== revision) throw new Problem(409, '草稿已变化，请核对后重试');
  if (!draft.value?.trim()) throw new Problem(400, '请先保存非空代码');
  return { code: draft.value, language, cases };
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
