import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export class Problem extends Error {
  constructor(status, message, current) {
    super(message);
    this.status = status;
    this.current = current;
  }
}

function transaction(db, action) {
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

function fields(value, path, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, '需要 JSON 对象');
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid(path, '含有不支持的字段');
}

function text(value, path, max) {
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

function validateCourse(item, path, versions) {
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
    fields(lesson, at, ['id', 'title', 'text', 'example', 'note', 'exercise']);
    identifier(lesson.id, `${at}.id`, sections);
    text(lesson.title, `${at}.title`, 100);
    text(lesson.text, `${at}.text`, 30000);
    if (lesson.example !== undefined) text(lesson.example, `${at}.example`, 10000);
    if (lesson.note !== undefined) {
      if (!lesson.example) invalid(`${at}.note`, '缺少示例');
      text(lesson.note, `${at}.note`, 3000);
    }
    const q = lesson.exercise;
    if (q === undefined) continue;
    fields(q, `${at} 单选题`, ['id', 'prompt', 'options']);
    identifier(q.id, `${at}.exercise.id`, questions);
    text(q.prompt, `${at}.exercise.prompt`, 1000);
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 8) {
      invalid(`${at}.exercise.options`, '需要 2 至 8 个选项');
    }
    const options = q.options.map((option, index) => text(option, `${at} 选项 ${index + 1}`, 500).trim());
    if (new Set(options).size !== options.length) invalid(`${at}.exercise.options`, '选项不能重复');
  }
  return { course, version, title, category, symbol, lessons };
}

function validateBatch(body) {
  const items = Array.isArray(body) ? body : [body];
  if (!items.length || items.length > 20) invalid('课程文件', '需要 1 至 20 个课程版本');
  const versions = new Set();
  return items.map((item, i) => validateCourse(item, `课程 ${i + 1}`, versions));
}

function insertCourses(db, courses, source) {
  const exists = db.prepare('SELECT 1 FROM course_version WHERE id=?');
  for (const { version } of courses) {
    if (exists.get(version)) throw new Problem(409, `版本 ${version} 已存在，请使用新的版本 ID`);
  }
  const insert = db.prepare('INSERT INTO course_version VALUES (?, ?, ?, ?, ?, ?)');
  const record = db.prepare('INSERT INTO publication VALUES (?, ?, ?)');
  const now = Date.now();
  for (const { version, course, title, symbol, category, lessons } of courses) {
    insert.run(version, course, title, symbol, category, JSON.stringify(lessons));
    record.run(version, source, now);
  }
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
      `);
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
    SELECT v.id, v.course, v.title, v.category, v.symbol, json_array_length(v.lessons) AS total,
      (SELECT coalesce(sum(revision), 0) FROM state WHERE version=v.id) AS changes,
      pub.source, pub.published, p.value, p.updated, (SELECT count(*) FROM state d
        WHERE d.version=v.id AND d.resource!='progress') AS drafts
    FROM course_version v LEFT JOIN state p ON p.version=v.id AND p.resource='progress'
    LEFT JOIN publication pub ON pub.version=v.id
    WHERE ? IS NULL OR v.course=?
    ORDER BY v.rowid
  `).all(courseId, courseId).map(({ value, ...course }) => ({ ...course, progress: JSON.parse(value) }));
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
    // Every progress or draft write increments one revision, even within the same millisecond.
    if (selected.length !== versions.length || selected.some(({ id, published, changes }) => {
      const snapshot = expected.get(id);
      return snapshot?.published !== published || snapshot.changes !== changes;
    })) {
      throw new Problem(409, '课程或学习记录已变化，请刷新课程库后重新确认');
    }
    const clearState = db.prepare('DELETE FROM state WHERE version=?');
    const clearPublication = db.prepare('DELETE FROM publication WHERE version=?');
    const remove = db.prepare('DELETE FROM course_version WHERE course=? AND id=?');
    for (const { id } of selected) {
      clearState.run(id);
      clearPublication.run(id);
      remove.run(course, id);
    }
    return { deleted: selected.map(item => item.id) };
  });
}

function versionFor(db, version) {
  const row = db.prepare(`SELECT v.lessons, pub.published FROM course_version v
    LEFT JOIN publication pub ON pub.version=v.id WHERE v.id=?`).get(version);
  if (!row) throw new Problem(404, '找不到课程版本');
  return { lessons: JSON.parse(row.lessons), published: row.published };
}

function readState(db, version, resource) {
  const row = db.prepare('SELECT revision, value FROM state WHERE version=? AND resource=?')
    .get(version, resource);
  return row ? { revision: row.revision, value: JSON.parse(row.value) } : { revision: 0, value: null };
}

export function study(db, version) {
  const { lessons, published } = versionFor(db, version);
  const progress = readState(db, version, 'progress');
  const drafts = Object.fromEntries(lessons.filter(item => item.exercise).map(({ exercise }) =>
    [exercise.id, readState(db, version, `drafts/${exercise.id}`)]));
  return { lessons, published, progress, drafts };
}

function validate(lessons, resource, value) {
  if (resource !== 'progress') {
    const lesson = lessons.find(item => item.exercise && `drafts/${item.exercise.id}` === resource);
    if (!lesson) throw new Problem(404, '题目不属于此课程版本');
    if (!Number.isInteger(value) || value < 0 || value >= lesson.exercise.options.length) {
      throw new Problem(400, '选项无效');
    }
    return value;
  }
  const { lesson, point, read, offset, completed = false } = value ?? {};
  const current = lessons.find(item => item.id === lesson);
  const ids = new Set(lessons.map(item => item.id));
  if (!current || !['text', 'example', 'exercise'].includes(point) || !current[point] ||
      !Array.isArray(read) || read.length > lessons.length || !read.every(id => ids.has(id)) ||
      typeof completed !== 'boolean' || (completed && new Set(read).size !== lessons.length) ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) {
    throw new Problem(400, '阅读位置无效');
  }
  return { lesson, point, read: [...new Set(read)], offset, ...(completed && { completed }) };
}

export function save(db, version, resource, body) {
  if (!Number.isSafeInteger(body?.revision) || body.revision < 0) {
    throw new Problem(400, '缺少有效修订号');
  }
  return transaction(db, () => {
    const { lessons, published } = versionFor(db, version);
    if (body.published !== undefined && body.published !== published) {
      throw new Problem(410, '原课程版本已删除并重新导入');
    }
    const value = validate(lessons, resource, body.value);
    const current = readState(db, version, resource);
    if (current.revision !== body.revision) {
      throw new Problem(409, '另一个窗口已保存了不同的版本', current);
    }
    const revision = current.revision + 1;
    db.prepare(`INSERT INTO state VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(version, resource) DO UPDATE SET
      revision=excluded.revision, value=excluded.value, updated=excluded.updated`)
      .run(version, resource, revision, JSON.stringify(value), Date.now());
    return { revision, value };
  });
}
