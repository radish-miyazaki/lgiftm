import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { comparison, findEscapes, findExternals, findUntyped } from "./boundary.ts";

const external = (rest: string, path = "./a_ffi.ts") => `@external(javascript, "${path}", "run")\n${rest}\n`;

test("外部関数と外部の型を読み取る", () => {
  const source = `${external("pub fn one(a: Int) -> Int")}${external("@internal\npub fn two() -> Nil")}${external("pub type Three")}`;
  const { externals, problems } = findExternals("client/a", source);
  assert.deepEqual(problems, []);
  assert.deepEqual(
    externals.map((e) => [e.kind, e.name, e.file, e.target]),
    [
      ["fn", "one", "client/a_ffi.ts", "run"],
      ["fn", "two", "client/a_ffi.ts", "run"],
      ["type", "Three", "client/a_ffi.ts", "run"],
    ],
  );
});

test("コメントと文字列の中は数えない", () => {
  const source = `// @external(javascript, "./a.ts", "a")\nconst a = "@external \\" // "\n${external("pub fn one() -> Int")}`;
  const { externals, problems } = findExternals("a", source);
  assert.deepEqual(problems, []);
  assert.equal(externals.length, 1);
});

test("型を比較できない外部関数を拒否する", () => {
  const cases = [
    external("fn hidden() -> Int"),
    external("pub fn plain() -> Int", "./a_ffi.mjs"),
    external("pub fn package() -> Int", "some-package"),
    `@external(erlang, "a", "b")\npub fn other() -> Int\n`,
    `@external(erlang, "a", "b")\n${external("pub fn both() -> Int")}`,
    external('@deprecated("old")\npub fn unreadable() -> Int'),
  ];
  for (const source of cases) assert.equal(findExternals("a", source).problems.length, 1, source);
});

test("型チェックを回避する書き方を拒否する", () => {
  const cases = [
    "const a = b as string;",
    "const a = b as unknown as string;",
    "function f(a: any): void {}",
    "const a: Array<any> = [];",
    "const a = <string>b;",
    "// @ts-ignore\nconst a = 1;",
    "// @ts-expect-error\nconst a = 1;",
  ];
  for (const source of cases) assert.equal(findEscapes("a.ts", source).length, 1, source);
});

test("型チェックを回避しない書き方を許可する", () => {
  const source = `import type { A as B } from "./b.ts";
import { type C as D, e } from "./c.ts";
const list = [1, 2] as const;
const text = "any as string"; // any as string
export const f = (a: B, d: D): unknown => e(a, d, list, text);
`;
  assert.deepEqual(findEscapes("a.ts", source), []);
});

test("型を付けていない外部の型を拒否する", () => {
  assert.equal(findUntyped("a", "export type Canvas$ = any;\n").length, 1);
  assert.equal(findUntyped("a", "export type Box$<I> = any;\n").length, 1);
  assert.deepEqual(
    findUntyped("a", "export type Color$ = Red | Rgb;\nexport function isRed(value: any): boolean;\n"),
    [],
  );
});

test("外部関数の数だけ、型を比較する行を生成する", () => {
  const { externals } = findExternals("client/a", external("pub fn one() -> Int") + external("pub type Two"));
  const text = comparison("client", externals);
  assert.equal(text.match(/^const _\d+: Same</gm)?.length, 2);
  assert.match(text, /from "\.\/dev\/javascript\/client\/client\/a\.d\.mts"/);
  assert.match(text, /from "\.\.\/src\/client\/a_ffi\.ts"/);
});

test("外部関数がなくても、外部の型だけでも、tsc が成功する", (t) => {
  const root = mkdtempSync(join(tmpdir(), "check-"));
  t.after(() => rmSync(root, { recursive: true }));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const { externals } = findExternals("app/a", external("pub type Handle"));
  write("package.json", '{ "type": "module" }');
  write("build/dev/javascript/app/app/a.d.mts", "export type Handle$ = number;\n");
  write("src/app/a_ffi.ts", "export type run = number;\n");
  write("build/none.ts", comparison("app", []));
  write("build/type_only.ts", comparison("app", externals));
  const tsc = join(import.meta.dirname, "../../node_modules/.bin/tsc");
  const flags = ["--noEmit", "--strict", "--target", "esnext", "--module", "nodenext", "--allowImportingTsExtensions"];
  const files = ["build/none.ts", "build/type_only.ts"];
  const { stdout, status } = spawnSync(tsc, [...flags, "--noUnusedLocals", ...files], { cwd: root, encoding: "utf8" });
  assert.equal(status, 0, stdout);
});

test("型が一致しなければ、tsc が失敗する", (t) => {
  const root = mkdtempSync(join(tmpdir(), "check-"));
  t.after(() => rmSync(root, { recursive: true }));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const implementations = {
    same: "(a: number): string => String(a)",
    result: "(a: number): number => a",
    parameter: "(a: string): string => a",
    missing: '(): string => ""',
    optional: "(a: number, b?: string): string => String(a) + b",
    untyped: "(a: number) => JSON.parse(String(a))",
  };
  const names = Object.keys(implementations);
  const { externals } = findExternals("app/a", names.map((n) => external(`pub fn ${n}(a: Int) -> String`)).join(""));
  write("package.json", '{ "type": "module" }');
  write(
    "build/dev/javascript/app/app/a.d.mts",
    names.map((n) => `export function ${n}(a: number): string;\n`).join(""),
  );
  write(
    "src/app/a_ffi.ts",
    Object.entries(implementations)
      .map(([n, code]) => `export const ${n} = ${code};\n`)
      .join(""),
  );
  write(
    "build/boundary.ts",
    comparison(
      "app",
      externals.map((e) => ({ ...e, target: e.name })),
    ),
  );
  const tsc = join(import.meta.dirname, "../../node_modules/.bin/tsc");
  const flags = ["--noEmit", "--strict", "--target", "esnext", "--module", "nodenext", "--allowImportingTsExtensions"];
  const { stdout, error } = spawnSync(tsc, [...flags, "build/boundary.ts"], { cwd: root, encoding: "utf8" });
  assert.equal(error, undefined);
  const failed = stdout.match(/^build\/boundary\.ts\(/gm)?.length;
  assert.equal(failed, names.length - 1, stdout);
  assert.doesNotMatch(stdout, /a_ffi\.ts/);
});
