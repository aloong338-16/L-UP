export function localDay() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].join('-');
}

export function initExternalPolicy(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS external_policy (
      id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO external_policy VALUES(1,1);
  `);
}

export function externalAllowed(db) {
  return Boolean(db.prepare('SELECT enabled FROM external_policy WHERE id=1').get().enabled);
}

export function setExternalAllowed(db, enabled) {
  const changed = db.prepare('UPDATE external_policy SET enabled=? WHERE id=1 AND enabled<>?')
    .run(Number(enabled), Number(enabled)).changes;
  if (changed && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='ai_policy'").get()) {
    db.exec('UPDATE ai_policy SET revision=revision+1');
  }
}
