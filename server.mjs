import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createAI } from './ai.mjs';
import { createWeb } from './web.mjs';
import { generations } from './generation.mjs';
import { courseTransfer, packLimit } from './transfer.mjs';
import { createCodePractice } from './code-practice.mjs';
import { openCWasmCandidate } from './runner/c-wasm-runner.mjs';
import { pdfLimits } from './public/pdf-scope.js';
import {
  changeRoute, deleteCourse, listCourses, notesExport, openLibrary, organize, pdfFigure, Problem, publish, removeBookmark,
  reviewDue, reviewHistory, reviewItems, routeLibrary, routeStudy, save, saveNote, setBookmark, study, submit,
  submitReview, deleteNote, routesExport, routesImport
} from './library.mjs';

const root = import.meta.dirname;
const personal = join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'L-UP');
const demo = join(tmpdir(), 'L-UP-experience');
const files = new Map([
  ['/', ['public/index.html', 'text/html']],
  ['/app.js', ['public/app.js', 'text/javascript']],
  ['/shared.js', ['public/shared.js', 'text/javascript']],
  ['/code-draft.js', ['public/code-draft.js', 'text/javascript']],
  ['/publisher.js', ['public/publisher.js', 'text/javascript']],
  ['/transfer.js', ['public/transfer.js', 'text/javascript']],
  ['/routes.js', ['public/routes.js', 'text/javascript']],
  ['/ai.js', ['public/ai.js', 'text/javascript']],
  ['/web.js', ['public/web.js', 'text/javascript']],
  ['/web-course.js', ['public/web-course.js', 'text/javascript']],
  ['/web-scope.js', ['public/web-scope.js', 'text/javascript']],
  ['/generation.js', ['public/generation.js', 'text/javascript']],
  ['/pdf-course.js', ['public/pdf-course.js', 'text/javascript']],
  ['/pdf-extract.js', ['public/pdf-extract.js', 'text/javascript']],
  ['/pdf-scope.js', ['public/pdf-scope.js', 'text/javascript']],
  ['/pdfjs/pdf.mjs', ['node_modules/pdfjs-dist/build/pdf.mjs', 'text/javascript']],
  ['/pdfjs/pdf.worker.mjs', ['node_modules/pdfjs-dist/build/pdf.worker.mjs', 'text/javascript']],
  ['/ai-endpoints.js', ['public/ai-endpoints.js', 'text/javascript']],
  ['/style.css', ['public/style.css', 'text/css']],
  ['/lucide.js', ['node_modules/lucide/dist/umd/lucide.min.js', 'text/javascript']],
]);

function pdfAsset(url) {
  const resource = /^\/pdfjs\/(?:cmaps\/[\w-]+\.bcmap|standard_fonts\/[\w-]+\.(?:pfb|ttf))$/.exec(url);
  const path = resource && `node_modules/pdfjs-dist/${url.slice('/pdfjs/'.length)}`;
  return path && existsSync(join(root, path)) && [path, 'application/octet-stream'];
}

// Resolve existing ancestors too, so a junction cannot redirect a new library into the repo.
function canonical(path) {
  if (existsSync(path)) return realpathSync(path);
  if (dirname(path) === path) throw new Error('数据目录不存在');
  return join(canonical(dirname(path)), basename(path));
}

function inside(base, path) {
  const diff = relative(base, path);
  return !isAbsolute(diff) && diff !== '..' && !diff.startsWith(`..${sep}`);
}

function pathsFor(testDir) {
  const normal = canonical(personal);
  const experience = canonical(demo);
  const repo = canonical(root);
  const temp = canonical(tmpdir());
  const overlap = (a, b) => inside(a, b) || inside(b, a);
  if (testDir !== undefined) {
    if (!testDir || !isAbsolute(testDir)) throw new Error('请指定独立临时测试目录');
    const test = realpathSync(testDir);
    if (!inside(temp, test) || test === temp || overlap(test, normal) ||
        overlap(test, experience) || overlap(test, repo)) throw new Error('测试目录未隔离');
    return [join(test, 'empty'), join(test, 'demo')];
  }
  if (overlap(normal, experience) || overlap(repo, normal) || overlap(repo, experience)) {
    throw new Error('学习库与仓库必须使用独立目录');
  }
  return [normal, experience];
}

function storageMessage(error) {
  if (['EACCES', 'EPERM', 'ERR_ACCESS_DENIED'].includes(error?.code)) {
    return '本地服务没有学习库目录的访问权限。请用当前账户重新启动 L-UP。';
  }
  if (error?.code === 'ENOSPC') return '本地磁盘空间不足，腾出空间后再试。';
  if (error?.code !== 'ERR_SQLITE_ERROR' || !Number.isInteger(error.errcode)) return;
  switch (error.errcode & 0xff) {
    case 5: // SQLITE_BUSY
    case 6: // SQLITE_LOCKED
      return '学习库正被另一个操作或服务占用。请等当前操作结束，或关闭多余的 L-UP 服务后重试。';
    case 8: // SQLITE_READONLY
      return '学习库或其目录不可写。请用有写入权限的账户启动 L-UP 后重试。';
    case 13: // SQLITE_FULL
      return '本地磁盘空间不足，腾出空间后再试。';
    case 14: // SQLITE_CANTOPEN
      return '无法打开学习库。请检查数据目录和当前账户的读写权限。';
  }
}

async function readJSON(req, limit = 16384) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new Problem(415, '需要 JSON');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Problem(413, `请求过大，最多 ${limit / 1024} KiB`);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new Problem(400, '无效的 JSON，请检查文件格式和 UTF-8 编码');
  }
}

export function createApp({ testDir, testing = false, mock, webMock, codeRunner } = {}) {
  if (testing && !testDir) throw new Error('请指定独立临时测试目录');
  const paths = pathsFor(testDir);
  const libraries = new Map();
  const transfer = courseTransfer();
  const code = createCodePractice(codeRunner);
  let ai;
  let web;
  function library(isDemo) {
    if (!libraries.has(isDemo)) {
      const dir = paths[Number(isDemo)];
      const file = join(dir, 'library.sqlite');
      if (canonical(file) !== file) throw new Error('学习库路径被重定向');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      libraries.set(isDemo, openLibrary(file, isDemo, { seed: !isDemo && testDir === undefined }));
    }
    return libraries.get(isDemo);
  }
  const webService = () => web ??= createWeb(library(false), {
    testing: testDir !== undefined, mock: testDir !== undefined ? webMock : undefined
  });

  const server = createServer(async (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    function json(status, data) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    }
    function html(status, data, filename) {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`
      });
      res.end(data);
    }
    try {
      const host = `127.0.0.1:${req.socket.localPort}`;
      if (req.headers.host !== host || (req.method !== 'GET' && req.headers.origin !== `http://${host}`)) {
        throw new Problem(403, '只接受本机同源请求');
      }
      const asset = req.method === 'GET' && (files.get(req.url) ?? pdfAsset(req.url));
      if (asset) {
        const [path, type] = asset;
        res.setHeader('Content-Type', type.startsWith('text/') ? `${type}; charset=utf-8` : type);
        if (req.url === '/' && testing) {
          const html = readFileSync(join(root, path), 'utf8');
          return res.end(html.replace('<html ', '<html data-preview '));
        }
        return res.end(readFileSync(join(root, path)));
      }
      const jobs = /^\/api\/generations(?:\/([a-f0-9-]{36}))?$/.exec(req.url);
      if (jobs) {
        const body = req.method === 'GET' ? undefined : await readJSON(req,
          64 * 1024 + Math.ceil(pdfLimits.figureBytes / 3) * 4);
        const db = library(false);
        return json(200, generations(db, req.method, jobs[1], body, (job, reading, selections) => {
          if (!web) throw new Problem(409, '网页正文预览已过期，请重新确认读取');
          return web.selectExcerpts(job, reading, selections);
        }));
      }
      const figure = /^\/api\/versions\/([\w-]{1,64})\/pdf-figure$/.exec(req.url);
      if (req.method === 'GET' && figure) {
        const bytes = pdfFigure(library(false), figure[1]);
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end(bytes);
      }
      const aiPath = /^\/api\/ai(?:\/(general|search|policy)(?:\/(test|explain|models|feedback|diagnosis|outline|chapter|pdf-chapter|web-chapter))?)?$/.exec(req.url);
      if (aiPath) {
        const body = req.method === 'GET' ? undefined : await readJSON(req);
        ai ??= createAI(library(false), { testing: testDir !== undefined, mock });
        return json(200, await ai(aiPath[1], aiPath[2], req.method, body));
      }
      const webPath = /^\/api\/web(?:\/(preview|search|read))?$/.exec(req.url);
      if (webPath) {
        const body = req.method === 'GET' ? undefined : await readJSON(req);
        return json(200, await webService().handle(webPath[1], req.method, body));
      }
      if (req.method === 'POST' && ['/api/courses', '/api/courses/import'].includes(req.url)) {
        const body = await readJSON(req, 1024 * 1024);
        return json(201, publish(library(false), body, req.url.endsWith('/import') ? 'json' : 'manual'));
      }
      const pack = /^\/api\/versions\/([\w-]{1,64})\/pack$/.exec(req.url);
      if (req.method === 'POST' && pack) {
        const body = await readJSON(req);
        return json(200, transfer.download(library(false), pack[1], body));
      }
      if (req.method === 'POST' && req.url === '/api/course-packs/preview') {
        const body = await readJSON(req, packLimit);
        return json(200, transfer.preview(library(false), body));
      }
      if (req.method === 'POST' && req.url === '/api/course-packs/import') {
        const body = await readJSON(req, packLimit + 64 * 1024);
        return json(200, transfer.import(library(false), body));
      }
      if (req.method === 'GET' && req.url === '/api/learning-records/export') {
        return json(200, transfer.recordsDownload(library(false)));
      }
      if (req.method === 'POST' && req.url === '/api/learning-records/preview') {
        const body = await readJSON(req, packLimit);
        return json(200, transfer.recordsPreview(library(false), body));
      }
      if (req.method === 'POST' && req.url === '/api/learning-records/import') {
        const body = await readJSON(req, packLimit + 64 * 1024);
        return json(200, transfer.recordsImport(library(false), body));
      }
      const deletion = /^\/api\/courses\/([\w-]{1,64})$/.exec(req.url);
      if (req.method === 'DELETE' && deletion) {
        const body = await readJSON(req, 1024 * 1024);
        return json(200, deleteCourse(library(false), deletion[1], body));
      }
      const routes = /^\/api\/routes(?:\/([\da-f-]{36})(?:\/versions\/([\w-]{1,64})\/study)?)?$/.exec(req.url);
      if (routes) {
        const [, id, version] = routes;
        if (req.method === 'GET' && !id) return json(200, routeLibrary(library(false)));
        if (req.method === 'GET' && version) return json(200, code.study(routeStudy(library(false), id, version)));
        if (!version && (id ? ['PUT', 'DELETE'].includes(req.method) : req.method === 'POST')) {
          const body = await readJSON(req, 32768);
          return json(id ? 200 : 201, changeRoute(library(false), id, body, req.method));
        }
        throw new Problem(405, '请求方法无效');
      }
      if (req.method === 'GET' && req.url === '/api/routes/export') {
        return json(200, routesExport(library(false)));
      }
      if (req.method === 'POST' && req.url === '/api/routes/import') {
        const body = await readJSON(req, 128 * 1024);
        return json(200, routesImport(library(false), body));
      }
      if (req.method === 'GET' && req.url === '/api/organize') {
        return json(200, organize(library(false)));
      }
      if (req.method === 'GET' && req.url === '/api/review/due') {
        return json(200, reviewDue(library(false)));
      }
      if (req.method === 'GET' && req.url === '/api/review/history') {
        return json(200, reviewHistory(library(false)));
      }
      const review = /^\/api\/review\/([\w-]{1,64})\/([\w-]{1,64})$/.exec(req.url);
      if (req.method === 'POST' && review) {
        const body = await readJSON(req, 16 * 1024);
        return json(200, submitReview(library(false), review[1], review[2], body));
      }
      if (req.method === 'GET' && req.url === '/api/review') {
        return json(200, reviewItems(library(false)));
      }
      if (req.method === 'GET' && req.url === '/api/history') {
        return json(200, organize(library(false)).submissions);
      }
      if (req.method === 'GET' && req.url === '/api/notes/export') {
        return html(200, notesExport(library(false)), 'l-up-notes.html');
      }
      const notes = /^\/api\/versions\/([\w-]{1,64})\/notes(?:\/([a-f0-9-]{36}))?$/.exec(req.url);
      if (notes) {
        const [, version, id] = notes;
        const body = req.method === 'GET' ? undefined : await readJSON(req, 128 * 1024);
        if (req.method === 'POST' && !id) return json(201, saveNote(library(false), version, body));
        if (req.method === 'PUT' && id) return json(200, saveNote(library(false), version, body, id));
        if (req.method === 'DELETE' && id) return json(200, deleteNote(library(false), version, id, body));
        throw new Problem(405, '请求方法无效');
      }
      const bookmarks = /^\/api\/versions\/([\w-]{1,64})\/bookmarks$/.exec(req.url);
      if (bookmarks) {
        const body = req.method === 'GET' ? undefined : await readJSON(req, 32 * 1024);
        if (req.method === 'POST') return json(201, setBookmark(library(false), bookmarks[1], body));
        if (req.method === 'DELETE') return json(200, removeBookmark(library(false), bookmarks[1], body));
        throw new Problem(405, '请求方法无效');
      }
      const practice = /^\/api\/versions\/([\w-]{1,64})\/code\/([\w-]{1,64})\/(sample|judge|run)$/.exec(req.url);
      const playground = req.url === '/api/code/playground';
      if (req.method === 'POST' && (practice || playground)) {
        const body = await readJSON(req, playground ? 256 * 1024 : practice[3] === 'run' ? 100 * 1024 : 4096);
        const controller = new AbortController();
        const disconnect = () => controller.abort();
        res.once('close', disconnect);
        try {
          if (res.destroyed) disconnect();
          const result = playground ? await code.executeFree(body, controller.signal) :
            await code.execute(library(false), ...practice.slice(1), body, controller.signal);
          if (!res.destroyed) return json(200, result);
          return;
        } finally {
          res.off('close', disconnect);
        }
      }
      if (req.method === 'GET' && req.url === '/api/code/status') {
        const languages = code.languages();
        return json(200, { available: languages.includes('c'), languages });
      }
      const match = /^\/api(\/demo)?\/(courses|versions\/([\w-]+)\/(study|progress|drafts\/[\w-]+|self\/[\w-]+|attempts\/[\w-]+))$/.exec(req.url);
      if (!match) throw new Problem(404, '找不到资源');
      const [, mode, route, version, resource] = match;
      const isDemo = Boolean(mode);
      if (route === 'courses' && req.method === 'GET') {
        return json(200, listCourses(library(isDemo)));
      }
      if (resource === 'study' && req.method === 'GET') {
        const data = study(library(isDemo), version);
        return json(200, isDemo ? data : code.study(data));
      }
      if (resource?.startsWith('attempts/') && req.method === 'POST') {
        const body = await readJSON(req);
        const data = submit(library(isDemo), version, resource.slice('attempts/'.length), body);
        return json(200, isDemo ? data : code.study(data));
      }
      if ((resource === 'progress' || resource?.startsWith('drafts/') || resource?.startsWith('self/')) && req.method === 'PUT') {
        // Allow JSON escaping even for a full code draft; other resources keep their existing limits.
        const body = await readJSON(req, resource.startsWith('drafts/') ? 128 * 1024 : undefined);
        return json(200, save(library(isDemo), version, resource, body));
      }
      throw new Problem(405, '请求方法无效');
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof Problem) json(error.status, { message: error.message, current: error.current });
      else {
        const message = storageMessage(error);
        json(message ? 503 : 500, { message: message ?? '本地服务处理失败，请重试。若仍然失败，请记录出错的操作。' });
      }
    }
  });
  server.on('close', () => {
    for (const db of libraries.values()) db.close();
  });
  return server;
}

if (import.meta.main) {
  const runnerRoot = process.env.LUP_C_RUNNER_ROOT ? resolve(process.env.LUP_C_RUNNER_ROOT) : root;
  const server = createApp({ codeRunner: openCWasmCandidate(runnerRoot) });
  const port = Number(process.env.PORT || 4310);
  server.once('error', error => {
    if (error.code === 'EADDRINUSE') {
      console.error(`端口 ${port} 已被占用，本次未启动新服务。`);
      console.error(`若 L-UP 已在运行，可直接访问 http://127.0.0.1:${port}/`);
      console.error('要重启，请在原启动窗口按 Ctrl+C 停止服务，再运行 npm start。其他程序占用端口时请按 README 更换端口。');
    } else {
      console.error(`L-UP 启动失败：${error.message}`);
    }
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`L-UP 已启动：http://127.0.0.1:${server.address().port}/`);
    console.log('请保留此窗口。停止服务请在此按 Ctrl+C。');
  });
}
