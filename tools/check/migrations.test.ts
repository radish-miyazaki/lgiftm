import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { branchPoints, checkMergedMigrations, checkMigrations } from "./migrations.ts";

const FIRST = `
  CREATE TABLE owners (id INTEGER PRIMARY KEY) STRICT;
  CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    owner INTEGER NOT NULL REFERENCES owners (id),
    size INTEGER NOT NULL CHECK (size > 0),
    UNIQUE (owner, size)
  ) STRICT;
  CREATE INDEX notes_by_size ON notes (size);
  INSERT INTO owners (id) VALUES (1);
`;

// FIRST の後に sql を適用したときの問題を返す
function check(...sql: string[]) {
  const files = new Map([FIRST, ...sql].map((text, i) => [`server/migrations/000${i + 1}_a.sql`, text]));
  return checkMigrations([...files.keys(), "a.ts"], (path) => files.get(path) ?? "").map((problem) =>
    problem.replace(/^server\/migrations\//, ""),
  );
}

test("前の版の Worker が動き続ける変更を許可する", () => {
  assert.deepEqual(check(), []);
  const added = [
    "CREATE TABLE tags (id INTEGER PRIMARY KEY AUTOINCREMENT, note TEXT UNIQUE REFERENCES notes (id));",
    "ALTER TABLE notes ADD COLUMN title TEXT; ALTER TABLE notes ADD COLUMN count INTEGER NOT NULL DEFAULT 0;",
    "CREATE INDEX notes_by_owner ON notes (owner) WHERE size > 10;",
    "CREATE TABLE totals (id INTEGER PRIMARY KEY); CREATE UNIQUE INDEX totals_by_id ON totals (id);",
    "INSERT INTO owners (id) SELECT 2; -- DROP TABLE owners",
  ];
  assert.deepEqual(check(...added), []);
});

test("前の版の Worker が動かなくなるか、データが消える変更を断る", () => {
  const cases: [string, RegExp][] = [
    ["DROP TABLE notes;", /DROP_TABLE notes|DELETE/],
    ["DROP INDEX notes_by_size;", /DROP_INDEX notes_by_size|DELETE/],
    ["DELETE FROM owners;", /DELETE owners/],
    ["UPDATE owners SET id = 2;", /UPDATE owners/],
    ["INSERT INTO owners (id) VALUES (1) ON CONFLICT DO UPDATE SET id = 3;", /UPDATE owners/],
    ["REPLACE INTO owners (id) VALUES (1);", /REPLACE/],
    ["CREATE TRIGGER t AFTER INSERT ON notes BEGIN SELECT 1; END;", /CREATE_TRIGGER/],
    ["CREATE VIEW v AS SELECT 1;", /CREATE_VIEW/],
    ["PRAGMA foreign_keys = off;", /PRAGMA foreign_keys/],
    ["BEGIN; COMMIT;", /TRANSACTION/],
    ["ALTER TABLE notes RENAME TO memos;", /表 notes がなくなる/],
    ["ALTER TABLE notes RENAME COLUMN size TO bytes;", /列 notes\.size が変わる/],
    ["ALTER TABLE notes ADD COLUMN a TEXT; ALTER TABLE notes DROP COLUMN a;", /./],
    ["ALTER TABLE notes ADD COLUMN a TEXT NOT NULL;", /notes\.a は NOT NULL/],
    ["ALTER TABLE notes ADD COLUMN a INTEGER NOT NULL DEFAULT 0 CHECK (a > 0);", /CHECK を足している/],
    ["ALTER TABLE notes ADD CONSTRAINT c CHECK (size > 9);", /./],
    ["CREATE UNIQUE INDEX u ON notes (owner);", /重複を断る索引 u/],
    ["CREATE TABLE a (b TEXT); ALTER TABLE a RENAME TO c;", /列を足すときだけ/],
    ["CREATE TABLE notes (id TEXT);", /適用できない/],
    ["INSERT INTO notes VALUES ('a', 9, 1);", /適用できない/],
    ["CREATE TABLE", /適用できない/],
  ];
  for (const [sql, expected] of cases) {
    const problems = check(sql);
    assert.equal(problems.length > 0, true, sql);
    assert.match(problems.join("\n"), expected, sql);
    assert.match(problems[0]!, /^0002_a\.sql: /, sql);
  }
});

test("問題のある migration より後は調べない", () => {
  assert.deepEqual(
    check("DELETE FROM owners;", "CREATE TABLE").map((problem) => problem.slice(0, 4)),
    ["0002"],
  );
});

test("名前と番号と置き場所を決めた形にする", () => {
  const find = (...names: string[]) => checkMigrations(names, () => "").length;
  assert.equal(find("server/migrations/0002_b.sql", "server/migrations/0001_a.sql"), 0);
  assert.equal(find("server/migrations/0001_a.sql", "server/migrations/0001_b.sql"), 1);
  assert.equal(find("server/migrations/0001_a.sql", "server/migrations/0003_b.sql"), 1);
  for (const name of ["0001_a.SQL", "1_a.sql", "0001-a.sql", "a/0001_a.sql"]) {
    assert.equal(find(`server/migrations/${name}`), 1, name);
  }
  assert.equal(find("client/0001_a.sql"), 1);
});

function repository(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "migrations-"));
  t.after(() => rmSync(root, { recursive: true }));
  const git = (...args: string[]) => {
    const names = ["-c", "user.name=a", "-c", "user.email=a@example.com"];
    const { status, stdout, stderr } = spawnSync("git", [...names, ...args], { cwd: root, encoding: "utf8" });
    assert.equal(status, 0, stderr);
    return stdout.trim();
  };
  git("init", "--quiet");
  const commit = (files: Record<string, string>, ...parents: string[]) => {
    rmSync(join(root, "server"), { recursive: true, force: true });
    mkdirSync(join(root, "server/migrations"), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, "server/migrations", name), text);
    git("add", "--all");
    return git("commit-tree", "-m", "a", ...parents.flatMap((parent) => ["-p", parent]), git("write-tree"));
  };
  return { root, commit };
}

test("merge した migration を、変えるか消したら断る", (t) => {
  const { root, commit } = repository(t);
  const empty = commit({});
  const base = commit({ "0001_a.sql": "1", "0002_b.sql": "2" }, empty);
  const added = commit({ "0001_a.sql": "1", "0002_b.sql": "2", "0003_c.sql": "3" }, base);
  const changed = commit({ "0001_a.sql": "1", "0002_b.sql": "3" }, base);
  const removed = commit({ "0002_b.sql": "2" }, base);
  const check = (tip: string, ...known: string[]) =>
    checkMergedMigrations(root, tip, branchPoints(root, tip, known)).join("\n");

  assert.equal(check(added, base), "");
  assert.match(check(changed, base), /^server\/migrations\/0002_b\.sql: [^\n]+$/);
  assert.match(check(removed, base), /^server\/migrations\/0001_a\.sql: [^\n]+$/);
  // 分かれた後に、known に入った migration は、消したことにならない
  assert.equal(check(changed, added), check(changed, base));
  assert.equal(check(commit({ "0001_a.sql": "1", "0002_b.sql": "2" }, base), added), "");
  // known を取り込んだ後は、取り込んだ migration も変えられない
  const merged = commit({ "0001_a.sql": "1", "0002_b.sql": "2", "0003_c.sql": "4" }, base, added);
  assert.match(check(merged, added), /^server\/migrations\/0003_c\.sql: [^\n]+$/);
  // まだ merge していない branch の migration は、直してよい
  assert.equal(check(changed, base, empty), "");
  assert.equal(check(changed), "");
  // 履歴がつながっていない commit があるとき
  assert.equal(check(changed, base, commit({ "0009_z.sql": "9" })), "");
  assert.throws(() => check("none", base), /merge-base/);
  assert.throws(() => checkMergedMigrations(root, "none", [base]), /ls-tree/);
});
