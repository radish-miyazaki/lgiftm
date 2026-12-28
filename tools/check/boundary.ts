// Gleam の外部関数と、その TypeScript の実装の型を比較するファイルを生成する。
// Gleam は外部関数の型が実装と一致するかをチェックしないので、tsc でチェックする。
import { stripTypeScriptTypes } from "node:module";
import { posix } from "node:path";

type External = {
  module: string;
  kind: "fn" | "type";
  name: string;
  // 外部の型が持つ型引数の数
  parameters: number;
  file: string;
  target: string;
};
type Found = { externals: External[]; problems: string[] };

const COMMENT_OR_STRING = /\/\/[^\n]*|"(?:[^"\\]|\\[^])*"/g;
const EXTERNAL =
  /@external\s*\(\s*(\w+)\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,?\s*\)\s*(?:@internal\s+)?(pub\s+)?(fn|type)\s+(\w+)(?:\(([^)]*)\))?/g;

// module は「client/output」のような、src からの名前
export function findExternals(module: string, source: string): Found {
  const code = source.replace(COMMENT_OR_STRING, (s) => (s.startsWith("//") ? "" : s));
  const count = code.replace(COMMENT_OR_STRING, '""').match(/@external\b/g)?.length ?? 0;
  const externals: External[] = [];
  const problems: string[] = [];
  let read = 0;
  for (const [, target, path, target_name, isPublic, kind, name, list = ""] of code.matchAll(EXTERNAL)) {
    read++;
    const where = `${module}.${name}`;
    if (target !== "javascript") problems.push(`${where}: javascript のほかの外部関数は使わない`);
    else if (!/^\.\.?\/.*\.ts$/.test(path!)) problems.push(`${where}: 実装は、相対パスの .ts に置く（${path}）`);
    // 公開していないものは型定義に出力されないので、比較できない
    else if (!isPublic) problems.push(`${where}: 型を比較するために pub にする（外に見せないなら @internal を付ける）`);
    else {
      const file = posix.join(posix.dirname(module), path!);
      const found = { module, name: name!, file, target: target_name! };
      if (kind === "fn") externals.push({ ...found, kind, parameters: 0 });
      else externals.push({ ...found, kind: "type", parameters: list.split(",").filter((item) => item.trim()).length });
    }
  }
  if (read !== count) problems.push(`${module}: @external が ${count} 個あるのに、${read} 個しか読めない`);
  return { externals, problems };
}

// 型チェックを回避する書き方を見つける。型として消える部分だけを見るので、文字列やコメントには当たらない
export function findEscapes(file: string, source: string): string[] {
  const problems: string[] = [];
  if (/@ts-(?:ignore|expect-error|nocheck)/.test(source))
    problems.push(`${file}: @ts- で始まる指示で、型チェックを無効にしない`);
  let left: string;
  try {
    left = stripTypeScriptTypes(source);
  } catch (error) {
    return [...problems, `${file}: 型を取り除けない（${error instanceof Error ? error.message : "原因不明"}）`];
  }
  const types = Array.from({ length: source.length }, (_, i) => (/\s/.test(left[i] ?? "") ? source[i] : "\0"))
    .join("")
    .replace(/\b(?:import|export)\s+type\s*[{*][^;]*;/g, "")
    .replace(/\btype\s+\w+\s+as\s+\w+/g, "");
  if (/\bany\b/.test(types)) problems.push(`${file}: any を使わない`);
  if (/\bas\s+(?!const\b)/.test(types)) problems.push(`${file}: as で型を変えない`);
  return problems;
}

// 型を付けていない外部の型は、any として出力され、どの型とも一致してしまう
export function findUntyped(module: string, declarations: string): string[] {
  return [...declarations.matchAll(/^(?:export |declare )*type (\w+)\$(?:<[^=]*>)? = any;/gm)].map(
    ([, name]) => `${module}.${name}: 外部の型には、@external で TypeScript の型を付ける`,
  );
}

// 型定義の中の、型（Name$）と、その型の関数（Name$Variant など）
const DECLARATION = /^(?:export |declare )*(?:type|function) (\w+)\$([\w$]*)([^;]*);/gm;

// 比較しても、違いが見つからない型を使う外部関数の、理由を返す。
// Result は、型定義が中身の型を使っていないので、中身が違っても一致する。any は、どの型とも一致する。
// 引数と戻り値に書いた型だけでなく、その型の値を作る関数の引数も見る。file と read には、型定義のパスと、その読み方を渡す
export function findUncomparable(file: string, name: string, read: (file: string) => string): string[] {
  const reasons = new Set<string>();
  const seen = new Set<string>();

  function visit(path: string, code: string) {
    if (/\b_\.Result\b/.test(code)) reasons.add("Result を使わず、失敗も表す専用の型にする");
    if (/\bany\b/.test(code)) reasons.add("any になるので、1 回しか使わない型変数を使わない");
    const imports = new Map(
      [...read(path).matchAll(/^import type \* as (\S+) from "([^"]+)";/gm)].map(([, as, from]) => [as, from!]),
    );
    for (const [, as, type] of code.matchAll(/(?:(\$\w+)\.)?\b([A-Z]\w*)\$(?!\w)/g)) {
      const from = as === undefined ? path : posix.join(posix.dirname(path), imports.get(as)!);
      if (seen.has(`${from} ${type}`)) continue;
      seen.add(`${from} ${type}`);
      for (const [, owner, variant, body] of read(from).matchAll(DECLARATION)) {
        if (owner !== type) continue;
        if (variant === "" && /= any$/.test(body!)) reasons.add(`${type} は any になるので使わない`);
        // 値を作る関数。値を調べる関数は「Name$is…」、読み取る関数は「Name$Variant$field」になる
        if (/^[A-Z]\w*$/.test(variant!)) visit(from, body!);
      }
    }
  }

  const declaration = new RegExp(`^export function ${name}\\b[^;]*;`, "m").exec(read(file))?.[0];
  if (declaration === undefined) return ["型定義に見つからない"];
  visit(file, declaration);
  return [...reasons];
}

// JavaScript の予約語や then と同じ名前の関数には、型定義で「$」が付く
export const declaredName = (declarations: string, name: string) =>
  new RegExp(`^export function ${name}\\$[<(]`, "m").test(declarations) ? `${name}$` : name;

// tsc は class を形だけで比べるので、値を持たないものなどが、別の型の値と一致する。
// private のメンバーを足し、宣言ごとに区別させる。もう一度渡しても、2 つ目は足さない
export const distinguish = (declarations: string) =>
  declarations.replace(
    /^((?:export |declare )class \w+(?:<[^>]*>)? extends _\.CustomType \{)(?! private)/gm,
    "$1 private readonly type: undefined;",
  );

// 外部関数がなくても、使っていない型として失敗しないように、型も公開する
const HEADER = `// tools/check が生成する。直接編集しない
export type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : { gleam: A; typescript: B };
export type Different<A, B> = Same<A, B> extends true ? { unused: A } : true;
`;

// パッケージの build/ に置く、型を比較するファイル
export function comparison(name: string, externals: External[]): string {
  const imports: string[] = [];
  const rows = externals.flatMap(({ module, kind, name: item, parameters, file, target }, i) => {
    imports.push(`import type * as g${i} from "./dev/javascript/${name}/${module}.d.mts";`);
    imports.push(`import type * as t${i} from "../src/${file}";`);
    // 引数と戻り値に分けると、型変数がすべて unknown になるので、関数の型のまま比べる
    if (kind === "fn") return `Same<typeof g${i}.${item}, typeof t${i}.${target}> = true; // ${module}.${item}`;
    const letters = Array.from({ length: parameters }, (_, j) => `"${j}"`);
    const fill = (list: string[]) => (list.length === 0 ? "" : `<${list.join(", ")}>`);
    const type = `t${i}.${target}${fill(letters)}`;
    return [
      `Same<g${i}.${item}$${fill(letters)}, ${type}> = true; // ${module}.${item}`,
      `Different<${type}, any> = true; // ${module}.${item} が any`,
      // TypeScript の側で使っていない型引数は、違っていても一致してしまう
      ...letters.map(
        (_, j) =>
          `Different<${type}, t${i}.${target}${fill(letters.with(j, '"other"'))}> = true; // ${module}.${item} の型引数`,
      ),
    ];
  });
  const uses = rows.map((_, i) => `_${i}`).join(", ");
  const lines = rows.map((row, i) => `const _${i}: ${row}`).join("\n");
  return `${imports.join("\n")}\n${HEADER}${lines}\nexport default [${uses}];\n`;
}
