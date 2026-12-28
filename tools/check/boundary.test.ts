import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  comparison,
  declaredName,
  distinguish,
  findEscapes,
  findExternals,
  findUncomparable,
  findUntyped,
} from "./boundary.ts";

const external = (rest: string, path = "./a_ffi.ts") => `@external(javascript, "${path}", "run")\n${rest}\n`;

test("外部関数と外部の型を読み取る", () => {
  const source = [
    external("pub fn one(a: fn(Int) -> Int, b: Int) -> Int"),
    external("@internal\npub fn two() -> Nil"),
    external("pub type Three"),
    external("pub type Four(\n  key,\n  value,\n)"),
  ].join("");
  const { externals, problems } = findExternals("client/a", source);
  assert.deepEqual(problems, []);
  assert.deepEqual(
    externals.map((e) => [e.kind, e.name, e.parameters, e.file, e.target]),
    [
      ["fn", "one", 0, "client/a_ffi.ts", "run"],
      ["fn", "two", 0, "client/a_ffi.ts", "run"],
      ["type", "Three", 0, "client/a_ffi.ts", "run"],
      ["type", "Four", 2, "client/a_ffi.ts", "run"],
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
    "export type Row = any;",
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

test("違いが見つからない型を使う外部関数を拒否する", () => {
  // Gleam 1.19.2 が出力する型定義の形
  const files: Record<string, string> = {
    "app/app/a.d.mts": `import type * as $dynamic from "../../gleam_stdlib/gleam/dynamic.d.mts";
import type * as $b from "../app/b.d.mts";
import type * as _ from "../gleam.d.mts";
import type { Task as Promise$ } from "./a_ffi.ts";

export type { Promise$ };

export class Node extends _.CustomType {
  /** @deprecated */
  constructor(value: number, children: _.List<Tree$>);
  /** @deprecated */
  value: number;
}
export function Tree$Node(value: number, children: _.List<Tree$>): Tree$;
export function Tree$isNode(value: any): value is Tree$;
export function Tree$Node$0(value: Tree$): number;

export type Tree$ = Node;

declare class Secret extends _.CustomType {
  /** @deprecated */
  constructor(argument$0: _.Result<number, string>);
}

export type Secret$ = Secret;

export function plain(tree: Tree$, secret: Secret$): Promise$<_.List<string>>;

export function generic<A, B>(
  promise: Promise$<A>,
  next: (x0: A) => Promise$<B>
): Promise$<B>;

export function result(): Promise$<
  _.Result<number, string>
>;

export function unused(value: any): undefined;

export function dynamic(rows: _.List<$dynamic.Dynamic$>): undefined;

export function nested_result(): $b.Outer$<number>;

export function nested_dynamic(): _.List<$b.Rows$>;
`,
    "app/app/b.d.mts": `import type * as $dynamic from "../../gleam_stdlib/gleam/dynamic.d.mts";
import type * as _ from "../gleam.d.mts";

export class Outer<I> extends _.CustomType {
  /** @deprecated */
  constructor(argument$0: I, argument$1: Inner$);
}
export function Outer$Outer<I>($0: I, $1: Inner$): Outer$<I>;

export type Outer$<I> = Outer<I>;

export class Inner extends _.CustomType {}
export function Inner$Inner($0: _.Result<number, string>): Inner$;

export type Inner$ = Inner;

export class Rows extends _.CustomType {}
export function Rows$Rows($0: $dynamic.Dynamic$): Rows$;

export type Rows$ = Rows;
`,
    "gleam_stdlib/gleam/dynamic.d.mts": "export type Dynamic$ = any;\n",
  };
  const find = (name: string) => findUncomparable("app/app/a.d.mts", name, (file) => files[file]!);
  assert.deepEqual(find("plain"), []);
  assert.deepEqual(find("generic"), []);
  const cases = {
    result: /^Result /,
    nested_result: /^Result /,
    unused: /^any /,
    dynamic: /^Dynamic /,
    nested_dynamic: /^Dynamic /,
    missing: /^型定義に見つからない$/,
  };
  for (const [name, reason] of Object.entries(cases)) {
    const reasons = find(name);
    assert.equal(reasons.length, 1, name);
    assert.match(reasons[0]!, reason);
  }
});

test("外部関数の数だけ、型を比較する行を生成する", () => {
  const { externals } = findExternals("client/a", external("pub fn one() -> Int") + external("pub type Two"));
  const text = comparison("client", externals);
  assert.equal(text.match(/^const _\d+: Same</gm)?.length, 2);
  assert.match(text, /from "\.\/dev\/javascript\/client\/client\/a\.d\.mts"/);
  assert.match(text, /from "\.\.\/src\/client\/a_ffi\.ts"/);
});

// 一時フォルダにファイルを書き、entries を tsc でチェックする
function check(t: TestContext, files: Record<string, string>, entries: string[]) {
  const root = mkdtempSync(join(tmpdir(), "check-"));
  t.after(() => rmSync(root, { recursive: true }));
  for (const [path, text] of Object.entries({ "package.json": '{ "type": "module" }', ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const tsc = join(import.meta.dirname, "../../node_modules/.bin/tsc");
  const flags = [
    "--noEmit",
    "--strict",
    "--target",
    "esnext",
    "--module",
    "nodenext",
    "--allowImportingTsExtensions",
    "--pretty",
    "false",
  ];
  const { stdout, status, error } = spawnSync(tsc, [...flags, "--noUnusedLocals", ...entries], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(error, undefined);
  return { stdout, status };
}

// 名前ごとの、型定義と実装を比較し、失敗した名前を返す
function failures(t: TestContext, source: string, declarations: string, implementations: string): string[] {
  const { externals } = findExternals("app/a", source);
  const boundary = comparison(
    "app",
    externals.map((e) => ({ ...e, target: e.name })),
  );
  const { stdout } = check(
    t,
    {
      "build/dev/javascript/app/app/a.d.mts": declarations,
      "src/app/a_ffi.ts": implementations,
      "build/boundary.ts": boundary,
    },
    ["build/boundary.ts"],
  );
  const errors = [...stdout.matchAll(/^(\S+)\((\d+),/gm)];
  return errors.map(([, file, line]) => {
    assert.equal(file, "build/boundary.ts", stdout);
    return /app\/a\.(.+)$/.exec(boundary.split("\n")[Number(line) - 1]!)![1]!;
  });
}

test("外部関数がなくても、外部の型だけでも、tsc が成功する", (t) => {
  const { externals } = findExternals("app/a", external("pub type Handle"));
  const files = {
    "build/dev/javascript/app/app/a.d.mts": "export type Handle$ = number;\n",
    "src/app/a_ffi.ts": "export type run = number;\n",
    "build/none.ts": comparison("app", []),
    "build/type_only.ts": comparison("app", externals),
  };
  const { stdout, status } = check(t, files, ["build/none.ts", "build/type_only.ts"]);
  assert.equal(status, 0, stdout);
});

test("型が一致しなければ、tsc が失敗する", (t) => {
  const implementations = {
    same: "(a: number): string => String(a)",
    result: "(a: number): number => a",
    parameter: "(a: string): string => a",
    missing: '(): string => ""',
    optional: "(a: number, b?: string): string => String(a) + b",
    untyped: "(a: number) => JSON.parse(String(a))",
  };
  const names = Object.keys(implementations);
  const failed = failures(
    t,
    names.map((n) => external(`pub fn ${n}(a: Int) -> String`)).join(""),
    names.map((n) => `export function ${n}(a: number): string;\n`).join(""),
    Object.entries(implementations)
      .map(([n, code]) => `export const ${n} = ${code};\n`)
      .join(""),
  );
  assert.deepEqual(failed, names.slice(1));
});

test("型引数と型変数が一致しなければ、tsc が失敗する", (t) => {
  // chain は、受け取った Promise を待ち、次の関数が返した Promise を返す
  const chain = "(promise: Promise(a), next: fn(a) -> Promise(b)) -> Promise(b)";
  const failed = failures(
    t,
    [
      ...["Promise(a)", "Pair(key, value)", "Unused(a)", "HalfUsed(key, value)"].map((n) => external(`pub type ${n}`)),
      ...["text", "number"].map((n) => external(`pub fn ${n}() -> Promise(String)`)),
      ...["chain", "swapped", "loose"].map((n) => external(`pub fn ${n}${chain}`)),
    ].join(""),
    `import type { Promised as Promise$, Pair as Pair$, Unused as Unused$, HalfUsed as HalfUsed$ } from "../../../../../src/app/a_ffi.ts";
export type { Promise$, Pair$, Unused$, HalfUsed$ };
export function text(): Promise$<string>;
export function number(): Promise$<string>;
${["chain", "swapped", "loose"].map((n) => `export function ${n}<A, B>(promise: Promise$<A>, next: (x0: A) => Promise$<B>): Promise$<B>;`).join("\n")}
`,
    `export type Promised<T> = globalThis.Promise<T>;
export type { Promised as Promise };
export type Pair<K, V> = [K, V];
export type Unused<T> = { count: number };
export type HalfUsed<K, V> = { key: K };
export const text = async (): Promise<string> => "";
export const number = async (): Promise<number> => 1;
export const chain = <A, B>(a: Promise<A>, next: (value: A) => Promise<B>): Promise<B> => a.then(next);
export const swapped = <A, B>(a: Promise<A>, next: (value: A) => Promise<B>): Promise<A> => a.finally(() => next);
export const loose = (a: Promise<unknown>, next: (value: unknown) => Promise<unknown>): Promise<unknown> => a.then(next);
`,
  );
  assert.deepEqual(failed, ["Unused の型引数", "HalfUsed の型引数", "number", "swapped", "loose"]);
});

test("予約語と同じ名前の関数を、型定義の名前で比較する", () => {
  const declarations =
    "export function then$<A>(a: A): A;\nexport function delete$(): undefined;\nexport function Row$Row(): Row$;\n";
  assert.deepEqual(
    ["then", "delete", "Row", "run"].map((name) => declaredName(declarations, name)),
    ["then$", "delete$", "Row", "run"],
  );
});

test("TypeScript の側で any になる外部の型を、tsc が拒否する", (t) => {
  const failed = failures(
    t,
    external("pub type Loose") + external("pub type Handle"),
    `import type { Loose as Loose$, Handle as Handle$ } from "../../../../../src/app/a_ffi.ts";
export type { Loose$, Handle$ };
`,
    "export type Loose = ReturnType<typeof JSON.parse>;\nexport type Handle = { id: number };\n",
  );
  assert.deepEqual(failed, ["Loose が any"]);
});

test("形が同じ別の型の値を、tsc が拒否する", (t) => {
  // Gleam 1.19.2 が出力する型定義の形
  const declarations = distinguish(`import type * as _ from "./gleam.d.mts";

export class Denied extends _.CustomType {}
export type Decision$ = Denied;

export class Accepted extends _.CustomType {}
export type Verdict$ = Accepted;

export class Loaded<I> extends _.CustomType {
  /** @deprecated */
  constructor(value: I);
  /** @deprecated */
  value: I;
}
export class Missing extends _.CustomType {}
export type Loaded$<I> = Loaded<I> | Missing;

export class Box<I> extends _.CustomType {
  /** @deprecated */
  constructor(value: I);
  /** @deprecated */
  value: I;
}
export type Box$<I> = Box<I>;

declare class Secret extends _.CustomType {
  /** @deprecated */
  constructor(argument$0: number);
  /** @deprecated */
  0: number;
}
export type Secret$ = Secret;

declare class Other extends _.CustomType {
  /** @deprecated */
  constructor(argument$0: number);
  /** @deprecated */
  0: number;
}
export type Other$ = Other;
export type { Secret$ as Exported };
`);
  assert.equal(distinguish(declarations), declarations);
  const files = {
    "gleam.d.mts": "export class CustomType {}\n",
    "a.d.mts": declarations,
    "use.ts": `import type * as a from "./a.d.mts";
declare const verdict: a.Verdict$, other: a.Other$, number: a.Loaded$<number>, box: a.Box$<string>, text: a.Loaded$<string>;
export const same: [a.Verdict$, a.Other$, a.Loaded$<string>] = [verdict, other, text];
export const decision: a.Decision$ = verdict;
export const secret: a.Secret$ = other;
export const loaded: a.Loaded$<string> = number;
export const boxed: a.Loaded$<string> = box;
`,
  };
  const { stdout } = check(t, files, ["use.ts"]);
  assert.deepEqual(stdout.match(/^\S+\(\d+/gm), ["use.ts(4", "use.ts(5", "use.ts(6", "use.ts(7"], stdout);
});
