import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import { client } from './transfer-fixture.mjs';

const [, , oldSource, newSource, ...extra] = process.argv;
assert(oldSource && newSource && !extra.length, 'Usage: node tests/m13-deployment.mjs <M11 source> <M12 source>');
assert.notEqual(resolve(oldSource), resolve(newSource));
const fixture = JSON.parse(readFileSync(new URL('./fixtures/m11.json', import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'l-up-m13-'));
const version = fixture.version;
const v = `versions/${version}`;
const note = 'M13-SYNTHETIC-NOTE';
const route = 'M13-SYNTHETIC-ROUTE';
const fileFor = profile => join(root, profile, 'L-UP', 'library.sqlite');

async function server(source, profile, run) {
  const appData = join(root, profile);
  const temp = join(root, 'service temp');
  mkdirSync(appData, { recursive: true });
  mkdirSync(temp, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(LOCALAPPDATA|TMPDIR|TMP|TEMP|PORT|NODE_OPTIONS|NODE_PATH)$/i.test(key)));
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: resolve(source), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, LOCALAPPDATA: appData, TEMP: temp, TMP: temp, TMPDIR: temp, PORT: '0' }
  });
  let timer;
  let output = '';
  const { promise: ready, resolve: listening, reject: startupFailed } = Promise.withResolvers();
  const stopped = new Promise(done => child.once('close', code => {
    startupFailed(new Error(`Production server exited (${code}): ${output}`));
    done();
  }));
  child.once('error', startupFailed);
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', text => {
      output += text;
      const origin = /^L-UP .+?(http:\/\/127\.0\.0\.1:\d+)\//m.exec(output)?.[1];
      if (origin) listening(origin);
    });
  }
  try {
    timer = setTimeout(() => startupFailed(new Error('Production server did not start')), 10_000);
    const origin = await ready;
    clearTimeout(timer);
    return await run(client(origin), origin);
  } finally {
    clearTimeout(timer);
    child.kill();
    await stopped;
  }
}

function copyClosedLibrary(from, to) {
  assert(['-wal', '-shm', '-journal'].every(suffix => !existsSync(from + suffix)),
    'Unexpected SQLite sidecar; do not copy only the main file');
  {
    using db = new DatabaseSync(from, { readOnly: true });
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  }
  copyFileSync(from, to, constants.COPYFILE_EXCL);
}

async function snapshot(app) {
  return {
    study: await app.study(version), courses: await app.api('courses'),
    routes: await app.api('routes'), organize: await app.api('organize')
  };
}

async function empty(app) {
  assert.deepEqual(await app.api('courses'), []);
  assert.deepEqual((await app.api('routes')).routes, []);
  assert.deepEqual(await app.api('organize'), { notes: [], bookmarks: [], mistakes: [], submissions: [] });
  const { enabled, roles, used } = await app.api('ai');
  assert.deepEqual({ enabled, roles, used }, { enabled: false, roles: {}, used: 0 });
}

async function checkHome(origin) {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', req => {
      if (new URL(req.request().url()).origin === origin) return req.continue();
      errors.push('Unexpected external request');
      return req.abort();
    });
    await page.goto(origin);
    await page.getByText('课程库还是空的', { exact: true }).waitFor();
    assert.equal(await page.locator('html[data-preview]').count(), 0);
    assert.deepEqual(errors, []);
    for (const asset of ['lucide.js', 'pdfjs/pdf.worker.mjs']) {
      const response = await fetch(`${origin}/${asset}`);
      assert.equal(response.status, 200, asset);
      await response.body.cancel();
    }
  } finally {
    await browser.close();
  }
}

try {
  await server(newSource, 'empty profile', async (app, origin) => {
    await empty(app);
    await checkHome(origin);
    assert(existsSync(fileFor('empty profile')));
  });
  const old = await server(oldSource, 'update profile', async app => {
    await empty(app);
    await app.api('courses/import', fixture, 201);
    await app.answer(version, 'anchor-q', 0);
    await app.answer(version, 'anchor-q', 1);
    await app.answer(version, 'practice-q', 1);
    await app.answer(version, 'draft-q', 1);
    await app.save(version, 'drafts/draft-q', 0);
    await app.save(version, 'progress', { lesson: 'draft', point: 'exercise', offset: 80, read: ['anchor', 'practice'] });
    const { published } = await app.study(version);
    await app.api(`${v}/notes`, { published, lesson: 'anchor', point: 'text', body: note }, 201);
    await app.api(`${v}/bookmarks`, { published, lesson: 'anchor', point: 'example' }, 201);
    await app.api('routes', { title: route, steps: [{ version, published, requirement: 'assessment' }] }, 201);
    return snapshot(app);
  });
  assert(old.study.stages[0].passed);
  copyClosedLibrary(fileFor('update profile'), join(root, 'pre-update.sqlite'));

  const updated = await server(newSource, 'update profile', async app => {
    assert.deepEqual(await snapshot(app), old);
    assert.deepEqual(await app.api('review/history'), []);
    const result = await app.api(`review/${version}/anchor-q`, { published: old.study.published, choice: 1 });
    assert(result.correct);
    const course = await app.pack(version);
    const records = await app.pack(version, true);
    assert.equal(course.schema, 1);
    assert.equal(records.schema, 2);
    assert.deepEqual(Object.keys(course).sort(), ['course', 'fingerprint', 'format', 'generated', 'integrity', 'rule', 'schema']);
    assert.deepEqual(Object.keys(records).sort(), [...Object.keys(course), 'records'].sort());
    assert.deepEqual(Object.keys(records.records).sort(), ['attempts', 'clocks', 'drafts', 'passes', 'progress']);
    for (const pack of [course, records]) {
      assert(!JSON.stringify(pack).includes(note));
      assert(!JSON.stringify(pack).includes(route));
    }
    return { course, records, state: await snapshot(app), history: await app.api('review/history') };
  });
  assert.equal(updated.history.length, 1);
  const backup = join(root, 'backup.sqlite');
  copyClosedLibrary(fileFor('update profile'), backup);
  const restored = fileFor('restore profile');
  mkdirSync(dirname(restored), { recursive: true });
  copyClosedLibrary(backup, restored);
  await server(newSource, 'restore profile', async app => {
    assert.deepEqual(await snapshot(app), updated.state);
    assert.deepEqual(await app.api('review/history'), updated.history);
    assert(!(await app.api('review/due')).some(item => item.question === 'anchor-q'));
    await app.save(version, 'drafts/draft-q', 1);
    assert.equal((await app.study(version)).drafts['draft-q'].value, 1);
  });

  await server(newSource, 'empty profile', async app => {
    for (const pack of [updated.course, updated.records]) {
      await app.install(pack, await app.preview(pack));
      const study = await app.study(version);
      assert.deepEqual(study.notes, []);
      assert.deepEqual(study.bookmarks, []);
      assert.deepEqual(await app.api('review/history'), []);
      assert.deepEqual((await app.api('routes')).routes, []);
      assert.equal(study.attempts.length, pack.records ? 4 : 0);
      assert.equal(study.drafts['draft-q'].value, pack.records ? 0 : null);
    }
    assert.equal((await app.api('ai')).used, 0);
  });
  console.log('M13 passed: clean Chrome startup, M11 to M12 data retention, closed SQLite restore, and both course pack scopes.');
} finally {
  rmSync(root, { recursive: true, maxRetries: 3 });
}
