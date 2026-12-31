// ローカルの Git hook と CI が共通で使うチェック用スクリプト。
//
//   node tools/check/main.ts fast                    フォーマット、ビルド、型、秘密情報、実行時の依存、SQL、mise のバージョン、ファイルの置き場所と import の向き
//   node tools/check/main.ts full                    fast のすべてとテスト
//   node tools/check/main.ts commits <head> [<除外する commit>...]   途中の commit に、秘密情報と大きすぎるファイルがなく、merge した migration が変わっていないか
//   node tools/check/main.ts downloads <gleam の保存先>   ダウンロードした Gleam の依存が、HEAD の manifest.toml にあるものと同じか。CI だけで使う
import { spawn } from "node:child_process";
import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import {
  comparison,
  declaredName,
  distinguish,
  findEscapes,
  findExternals,
  findUncomparable,
  findUntyped,
} from "./boundary.ts";
import { checkCommits, checkWorkingFiles, workingFiles } from "./contents.ts";
import { checkGleamPackages, checkImports, checkNpmPackages } from "./dependencies.ts";
import { checkDownloads } from "./downloads.ts";
import { branchPoints, checkMergedMigrations, checkMigrations } from "./migrations.ts";
import { checkMise } from "./mise.ts";
import { checkStructure } from "./structure.ts";

type Step = { name: string; run: () => Promise<string[]> };

const ROOT = join(import.meta.dirname, "../..");
const PACKAGES = ["core", "client", "server"];
const WITH_TYPESCRIPT = ["client", "server"];
const FORMATTED = /\.(?:ts|json|css)$/;
// prettier を導入する前からあるファイル
const NOT_FORMATTED = /^tools\/check-files\//;

// 失敗したときだけ、出力を返す。timeout はミリ秒で、0 なら時間を限らない
function run(command: string, args: string[], folder = ".", timeout = 0): Promise<string[]> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: join(ROOT, folder), stdio: ["ignore", "pipe", "pipe"], timeout });
    const output: Buffer[] = [];
    child.stdout.on("data", (data: Buffer) => output.push(data));
    child.stderr.on("data", (data: Buffer) => output.push(data));
    child.on("error", (error) => resolve([`${command} を実行できない（${error.message}）`]));
    child.on("close", (code) => {
      const text = Buffer.concat(output).toString("utf8").trimEnd();
      resolve(code === 0 ? [] : [`${folder}: ${command} ${args[0]} が失敗した（${code}）\n${text}`]);
    });
  });
}

const inPackages = async (names: string[], step: (name: string) => Promise<string[]>) =>
  (await Promise.all(names.map(step))).flat();
const inNode = (name: string) => join(ROOT, "node_modules/.bin", name);

// 型定義と実装の型を比較するファイルを生成する。外部関数も TypeScript もなければ、tsc の実行は要らない
function compare(name: string, files: string[]): { problems: string[]; needsTsc: boolean } {
  const problems: string[] = [];
  // Gleam の出力を直接書き換える。Gleam は、ソースが変わったモジュールだけを出力し直す
  for (const path of globSync(join(ROOT, name, "build/dev/javascript/**/*.d.mts"))) {
    const declarations = readFileSync(path, "utf8");
    const distinguished = distinguish(declarations);
    if (distinguished !== declarations) writeFileSync(path, distinguished);
  }
  const externals = files
    .filter((path) => path.startsWith(`${name}/`) && path.endsWith(".gleam"))
    .flatMap((path) => {
      const [, folder, ...rest] = path.split("/");
      const module = rest.join("/").replace(/\.gleam$/, "");
      const found = findExternals(module, readFileSync(join(ROOT, path), "utf8"));
      if (found.externals.length > 0 && folder !== "src") found.problems.push(`${path}: 外部関数は src に置く`);
      problems.push(...found.problems);
      const declarations = join(ROOT, name, "build/dev/javascript", name, `${module}.d.mts`);
      if (found.externals.length === 0 && !WITH_TYPESCRIPT.includes(name)) return [];
      if (!existsSync(declarations)) {
        problems.push(`${path}: 型定義が生成されていない`);
        return found.externals;
      }
      const readText = (file: string) => readFileSync(file, "utf8");
      const text = readText(declarations);
      problems.push(...findUntyped(module, text));
      for (const { name: item } of found.externals.filter(({ kind }) => kind === "fn")) {
        const reasons = findUncomparable(declarations, item, readText);
        problems.push(...reasons.map((reason) => `${module}.${item}: ${reason}`));
      }
      return found.externals.map((external) => ({ ...external, name: declaredName(text, external.name) }));
    });
  if (!WITH_TYPESCRIPT.includes(name)) {
    if (externals.length > 0) problems.push(`${name}: 外部関数を置かない`);
    return { problems, needsTsc: false };
  }
  const implementations = files.filter((path) => path.startsWith(`${name}/`) && path.endsWith(".ts"));
  for (const path of implementations) {
    problems.push(...findEscapes(path, readFileSync(join(ROOT, path), "utf8")));
  }
  writeFileSync(join(ROOT, name, "build/boundary.ts"), comparison(name, externals));
  console.log(`  ${name}: 外部関数と外部の型 ${externals.length} 個を、実装の型と比較します`);
  return { problems, needsTsc: externals.length > 0 || implementations.length > 0 };
}

async function checkTypes(files: string[]): Promise<string[]> {
  const built = await inPackages(PACKAGES, (name) => run("gleam", ["build", "--warnings-as-errors"], name));
  if (built.length > 0) return built;
  const compared = PACKAGES.map((name) => ({ name, ...compare(name, files) }));
  // テストは Node の型も使うので、別の設定でチェックする
  const tests = WITH_TYPESCRIPT.map((name) => `${name}/test`).filter((folder) =>
    files.some((path) => path.startsWith(`${folder}/`) && path.endsWith(".ts")),
  );
  const folders = [".", ...compared.filter(({ needsTsc }) => needsTsc).map(({ name }) => name), ...tests];
  const typed = await inPackages(folders, (folder) => run(inNode("tsc"), ["--project", "."], folder));
  return [...compared.flatMap(({ problems }) => problems), ...typed];
}

async function checkFormat(files: string[]): Promise<string[]> {
  const others = files.filter((path) => FORMATTED.test(path) && !NOT_FORMATTED.test(path));
  const results = await Promise.all([
    inPackages(PACKAGES, (name) => run("gleam", ["format", "--check"], name)),
    run(inNode("prettier"), ["--check", ...others]),
  ]);
  return results.flat();
}

async function checkDependencies(files: string[]): Promise<string[]> {
  const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
  const information = "build/package-information.json";
  const exported = await inPackages(PACKAGES, (name) =>
    run("gleam", ["export", "package-information", "--out", information], name),
  );
  if (exported.length > 0) return exported;
  const isApp = (path: string) => WITH_TYPESCRIPT.some((name) => path.startsWith(`${name}/src/`));
  return [
    ...PACKAGES.flatMap((name) => {
      const config = JSON.parse(read(`${name}/${information}`)) as { "gleam.toml": { dependencies: object } };
      return checkGleamPackages(name, Object.keys(config["gleam.toml"].dependencies), read(`${name}/manifest.toml`));
    }),
    ...files
      .filter((path) => posix.basename(path) === "package.json")
      .flatMap((path) => checkNpmPackages(path, read(path))),
    ...files
      .filter((path) => isApp(path) && /\.(?:ts|mjs)$/.test(path))
      .flatMap((path) => checkImports(path, read(path))),
  ];
}

function checkWorkflows(files: string[]): string[] {
  const workflows = files.filter((path) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path));
  return checkMise(workflows.map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") })));
}

function stepsOf(mode: string): Step[] {
  const files = workingFiles(ROOT);
  const tests = files.filter((path) => posix.basename(path).endsWith(".test.ts"));
  const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
  const fast: Step[] = [
    { name: "秘密情報とファイルサイズ", run: async () => checkWorkingFiles(ROOT, files) },
    { name: "フォーマット", run: () => checkFormat(files) },
    { name: "実行時の依存", run: () => checkDependencies(files) },
    {
      name: "SQL のファイル",
      run: async () => checkMigrations(files, read),
    },
    { name: "mise のバージョン", run: async () => checkWorkflows(files) },
    { name: "ファイルの置き場所と import の向き", run: async () => checkStructure(files, read) },
    { name: "ビルドと型チェック", run: () => checkTypes(files) },
  ];
  if (mode === "fast") return fast;
  return [
    ...fast,
    { name: "Gleam のテスト", run: () => inPackages(PACKAGES, (name) => run("gleam", ["test"], name)) },
    {
      name: "TypeScript のテスト",
      // 1 つのテストが時間切れになっても、タイマーや接続が残っていると node が終わらないので、全体の時間も限る。
      // --test-force-exit でも終わるが、await を忘れたテストの失敗を見逃すので、使わない
      run: () => run("node", ["--test", "--test-timeout=60000", ...tests], ".", 180_000),
    },
  ];
}

async function runSteps(steps: Step[]): Promise<boolean> {
  let isOk = true;
  for (const { name, run } of steps) {
    const start = performance.now();
    const problems = await run();
    console.log(`${problems.length === 0 ? "成功" : "失敗"} ${name}（${Math.round(performance.now() - start)}ms）`);
    for (const problem of problems) console.error(problem);
    isOk &&= problems.length === 0;
  }
  return isOk;
}

const [mode, target, ...known] = process.argv.slice(2);
if (mode === "commits" && target) {
  const problems = [
    ...checkCommits(ROOT, target, known),
    ...checkMergedMigrations(ROOT, target, branchPoints(ROOT, target, known)),
  ];
  for (const problem of problems) console.error(problem);
  process.exitCode = problems.length === 0 ? 0 : 1;
} else if (mode === "downloads" && target) {
  const { count, problems } = checkDownloads(ROOT, PACKAGES, target);
  if (problems.length === 0) console.log(`ダウンロードした Gleam の依存 ${count} 個は、manifest.toml と同じ`);
  for (const problem of problems) console.error(problem);
  process.exitCode = problems.length === 0 ? 0 : 1;
} else if (mode === "fast" || mode === "full") {
  process.exitCode = (await runSteps(stepsOf(mode))) ? 0 : 1;
} else {
  throw new Error("fast、full、commits <head>、downloads <gleam の保存先> のどれかを指定する");
}
