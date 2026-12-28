// D1 の migration が、名前の順に適用でき、前の版の Worker が動き続ける変更だけかをチェックする。
// デプロイの途中と、前の版に戻した後は、新しい表を前の版の Worker が使う。
import { spawnSync } from "node:child_process";
import { constants, DatabaseSync, type SQLOutputValue } from "node:sqlite";

const FOLDER = "server/migrations/";
const NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

// 使ってよい操作。SQLite が、文を実行する前に 1 つずつ知らせてくる
const ALLOWED = new Set([
  constants.SQLITE_CREATE_TABLE,
  constants.SQLITE_CREATE_INDEX,
  constants.SQLITE_ALTER_TABLE,
  constants.SQLITE_INSERT,
  constants.SQLITE_READ,
  constants.SQLITE_SELECT,
  constants.SQLITE_FUNCTION,
  constants.SQLITE_REINDEX,
]);
const NAMES = new Map(Object.entries(constants).map(([name, code]) => [code, name.replace("SQLITE_", "")]));
// 表を作るか変えると、SQLite が自分で書き換える表
const INTERNAL = /^sqlite_/;

type Row = Record<string, SQLOutputValue>;
type Table = { columns: Row[]; unique: SQLOutputValue[]; checks: number };

function readTables(database: DatabaseSync): Map<string, Table> {
  const rows = (sql: string, ...values: string[]): Row[] => database.prepare(sql).all(...values);
  return new Map(
    rows("SELECT name, sql FROM sqlite_schema WHERE type = 'table'").map((table) => {
      const name = String(table["name"]);
      const indexes = rows('SELECT name FROM pragma_index_list(?) WHERE "unique" = 1', name);
      return [
        name,
        {
          columns: rows("SELECT * FROM pragma_table_xinfo(?)", name),
          unique: indexes.map((index) => index["name"] ?? null),
          checks: String(table["sql"]).match(/\bcheck\b/gi)?.length ?? 0,
        },
      ];
    }),
  );
}

// 前からある表に、列を足しただけかを調べる
function compare(before: Map<string, Table>, after: Map<string, Table>, alterations: number): string[] {
  const problems: string[] = [];
  let added = 0;
  for (const [name, { columns, unique, checks }] of before) {
    const now = after.get(name);
    if (!now) {
      problems.push(`表 ${name} がなくなるか、名前が変わる`);
      continue;
    }
    for (const [i, column] of columns.entries()) {
      if (JSON.stringify(now.columns[i]) !== JSON.stringify(column)) {
        problems.push(`列 ${name}.${column["name"]} が変わる`);
      }
    }
    const extra = now.columns.slice(columns.length);
    added += extra.length;
    for (const column of extra) {
      if (column["notnull"] && column["dflt_value"] === null) {
        problems.push(`列 ${name}.${column["name"]} は NOT NULL なので、初期値が要る`);
      }
    }
    // 前の版の Worker は、足した条件を知らずに書き込む
    if (now.checks > checks) problems.push(`前からある表 ${name} に、CHECK を足している`);
    for (const index of now.unique) {
      if (!unique.includes(index)) problems.push(`前からある表 ${name} に、重複を断る索引 ${index} を足している`);
    }
  }
  if (problems.length === 0 && alterations !== added)
    problems.push("ALTER TABLE は、前からある表に列を足すときだけ使う");
  return problems;
}

function apply(database: DatabaseSync, sql: string): string[] {
  const before = readTables(database);
  const denied = new Set<string>();
  let alterations = 0;
  database.setAuthorizer((action, first) => {
    if (action === constants.SQLITE_ALTER_TABLE) alterations++;
    const internal =
      (action === constants.SQLITE_UPDATE && INTERNAL.test(first ?? "")) ||
      // 列を足すと、SQLite が今の行を調べるために自分で使う
      (action === constants.SQLITE_PRAGMA && first === "quick_check");
    if (internal || ALLOWED.has(action)) return constants.SQLITE_OK;
    denied.add(`使えない操作: ${[NAMES.get(action) ?? action, first].filter(Boolean).join(" ")}`);
    return constants.SQLITE_DENY;
  });
  try {
    database.exec(sql);
  } catch (error) {
    return denied.size > 0 ? [...denied] : [`適用できない（${error instanceof Error ? error.message : error}）`];
  } finally {
    database.setAuthorizer(null);
  }
  // REPLACE は、行を消してから足すが、足す操作としてしか知らされない
  if (/\breplace\b/i.test(sql)) return ["使えない操作: REPLACE"];
  return compare(before, readTables(database), alterations);
}

export function checkMigrations(files: string[], read: (path: string) => string): string[] {
  const problems: string[] = [];
  const paths = files.filter((path) => path.toLowerCase().endsWith(".sql")).sort();
  for (const [i, path] of paths.entries()) {
    const number = path.startsWith(FOLDER) ? NAME.exec(path.slice(FOLDER.length))?.[1] : undefined;
    if (!number) problems.push(`${path}: SQL は ${FOLDER} に、0001_create_images.sql の形の名前で置く`);
    else if (Number(number) !== i + 1) problems.push(`${path}: 番号は、0001 から 1 つずつ増やす`);
  }
  if (problems.length > 0) return problems;

  const database = new DatabaseSync(":memory:");
  try {
    for (const path of paths) {
      const found = apply(database, read(path));
      // 途中で止まった後の結果は、あてにならない
      if (found.length > 0) return found.map((problem) => `${path}: ${problem}`);
    }
  } finally {
    database.close();
  }
  return [];
}

function readTree(root: string, commit: string): Map<string, string> {
  const args = ["ls-tree", "-r", "-z", "--end-of-options", commit, FOLDER];
  const { status, stdout, stderr } = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (status !== 0) throw new Error(`git ls-tree が失敗した（${stderr}）`);
  const entries = stdout.split("\0").flatMap((line) => {
    const [, blob, path] = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(line) ?? [];
    return blob && path ? [[path, blob] as const] : [];
  });
  return new Map(entries);
}

// tip が known のそれぞれと分かれた所の commit を返す。
// known の先頭と比べると、分かれた後に known に入ったファイルを、tip が消したように見える
export function branchPoints(root: string, tip: string, known: string[]): string[] {
  const points = known.map((commit) => {
    const args = ["merge-base", "--end-of-options", tip, commit];
    const { status, stdout, stderr } = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    if (status !== 0 && status !== 1) throw new Error(`git merge-base が失敗した（${stderr}）`);
    return stdout.trim();
  });
  // 履歴がつながっていない commit があれば、全部に共通の migration はない
  return points.includes("") ? [] : points;
}

// D1 は、適用した migration を名前で覚え、もう一度は適用しない。
// merge した後に中身を変えても反映されないので、bases の全部にある migration は、変えることも消すことも断る
export function checkMergedMigrations(root: string, tip: string, bases: string[]): string[] {
  const [first, ...others] = bases.map((commit) => readTree(root, commit));
  if (!first) return [];
  const now = readTree(root, tip);
  return [...first]
    .filter(([path, blob]) => others.every((tree) => tree.get(path) === blob) && now.get(path) !== blob)
    .map(([path]) => `${path}: merge した migration は変えずに、新しい番号のファイルを足す`);
}
