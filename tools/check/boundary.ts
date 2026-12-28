// Gleam の外部関数と、その TypeScript の実装の型を比較するファイルを生成する。
// Gleam は外部関数の型が実装と一致するかをチェックしないので、tsc でチェックする。
import { stripTypeScriptTypes } from "node:module";
import { posix } from "node:path";

type External = { module: string; kind: "fn" | "type"; name: string; file: string; target: string };
type Found = { externals: External[]; problems: string[] };

const COMMENT_OR_STRING = /\/\/[^\n]*|"(?:[^"\\]|\\[^])*"/g;
const EXTERNAL =
  /@external\s*\(\s*(\w+)\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,?\s*\)\s*(?:@internal\s+)?(pub\s+)?(fn|type)\s+(\w+)/g;

// module は「client/output」のような、src からの名前
export function findExternals(module: string, source: string): Found {
  const code = source.replace(COMMENT_OR_STRING, (s) => (s.startsWith("//") ? "" : s));
  const count = code.replace(COMMENT_OR_STRING, '""').match(/@external\b/g)?.length ?? 0;
  const externals: External[] = [];
  const problems: string[] = [];
  let read = 0;
  for (const [, target, path, target_name, isPublic, kind, name] of code.matchAll(EXTERNAL)) {
    read++;
    const where = `${module}.${name}`;
    if (target !== "javascript") problems.push(`${where}: javascript のほかの外部関数は使わない`);
    else if (!/^\.\.?\/.*\.ts$/.test(path!)) problems.push(`${where}: 実装は、相対パスの .ts に置く（${path}）`);
    // 公開していないものは型定義に出力されないので、比較できない
    else if (!isPublic) problems.push(`${where}: 型を比較するために pub にする（外に見せないなら @internal を付ける）`);
    else {
      const file = posix.join(posix.dirname(module), path!);
      externals.push({ module, kind: kind === "fn" ? "fn" : "type", name: name!, file, target: target_name! });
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
    .replace(/\b(?:import|export)\s+type\b[^;]*;/g, "")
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

// 外部関数がなくても、使っていない型として失敗しないように、型も公開する
const HEADER = `// tools/check が生成する。直接編集しない
export type Shape<F> = F extends (...args: infer P) => infer R ? [P, R] : never;
export type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : { gleam: A; typescript: B };
`;

// パッケージの build/ に置く、型を比較するファイル
export function comparison(name: string, externals: External[]): string {
  const imports: string[] = [];
  const rows = externals.map(({ module, kind, name: item, file, target }, i) => {
    imports.push(`import type * as g${i} from "./dev/javascript/${name}/${module}.d.mts";`);
    imports.push(`import type * as t${i} from "../src/${file}";`);
    const pair =
      kind === "fn" ? `Shape<typeof g${i}.${item}>, Shape<typeof t${i}.${target}>` : `g${i}.${item}$, t${i}.${target}`;
    return `const _${i}: Same<${pair}> = true; // ${module}.${item}`;
  });
  const uses = externals.map((_, i) => `_${i}`).join(", ");
  return `${imports.join("\n")}\n${HEADER}${rows.join("\n")}\nexport default [${uses}];\n`;
}
