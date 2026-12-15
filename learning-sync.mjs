import { createHash, randomUUID } from 'node:crypto';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const clockActor = /^[lr][a-f0-9]{64}$/;
export const eventId = /^(?:[a-f0-9]{64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;
export const counterLimit = 1_000_000_000_000;
export const compareAttempts = (a, b) => a.sequence - b.sequence || (a.event > b.event) - (a.event < b.event);
export const equalValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function positionOf(progress) {
  if (!progress) return null;
  const { lesson, point, offset, viewport = null } = progress;
  return { lesson, point, offset, viewport };
}

export const defaultValue = key => key === 'completed' || key.startsWith('read/') ? false : null;

export function valuesOf({ progress, drafts }) {
  const values = new Map();
  if (progress) {
    values.set('position', positionOf(progress));
    if (progress.completed) values.set('completed', true);
    for (const id of progress.read) values.set(`read/${id}`, true);
  }
  for (const { question, choice } of drafts) values.set(`drafts/${question}`, choice);
  return values;
}

// Old snapshots have no causal information. Recognize identical known values,
// but do not invent a deletion for a field that was absent in an old file.
export function legacyClock(key, value) {
  return value === defaultValue(key) ? {} : { [`l${hash([key, value])}`]: 1 };
}

export function legacyConsumedClock(key) {
  return { [`l${hash([key, 'submitted-without-draft'])}`]: 1 };
}

export function legacyAttempt(version, { question, choice, submitted }, sequence) {
  return hash([version, question, choice, submitted, sequence]);
}

export function readClocks(db, version) {
  const row = db.prepare('SELECT clocks FROM record_clock WHERE version=?').get(version);
  return row ? JSON.parse(row.clocks) : {};
}

export function storeClocks(db, version, clocks) {
  db.prepare(`INSERT INTO record_clock VALUES (?, ?) ON CONFLICT(version) DO UPDATE SET clocks=excluded.clocks`)
    .run(version, JSON.stringify(clocks));
}

export function writerFor(db, version) {
  const { secret } = db.prepare('SELECT secret FROM record_replica WHERE id=1').get();
  return `r${hash([secret, version])}`;
}

export function advance(clock, writer) {
  if (clock[writer] === counterLimit) writer = `r${hash(randomUUID())}`;
  return { ...clock, [writer]: (clock[writer] ?? 0) + 1 };
}

export function trackRecordChange(db, version, resource, before, after) {
  const values = value => resource === 'progress' ? valuesOf({ progress: value, drafts: [] }) : new Map([[resource, value]]);
  const a = values(before);
  const b = values(after);
  const changes = [...new Set([...a.keys(), ...b.keys()])].map(key => {
    const previous = a.get(key) ?? defaultValue(key);
    const next = b.get(key) ?? defaultValue(key);
    return [key, previous, next];
  }).filter(([, previous, next]) => !equalValue(previous, next));
  if (!changes.length) return;
  const clocks = readClocks(db, version);
  const writer = writerFor(db, version);
  for (const [key, previous] of changes) {
    clocks[key] = advance(clocks[key] ?? legacyClock(key, previous), writer);
  }
  storeClocks(db, version, clocks);
}

export function compareClocks(a, b) {
  let ahead = false;
  let behind = false;
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    ahead ||= (a[id] ?? 0) > (b[id] ?? 0);
    behind ||= (a[id] ?? 0) < (b[id] ?? 0);
  }
  return ahead === behind ? 0 : ahead ? 1 : -1;
}

export function joinClocks(a, b) {
  return Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])]
    .map(id => [id, Math.max(a[id] ?? 0, b[id] ?? 0)]));
}
