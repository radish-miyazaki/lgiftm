// client と server の src で、TypeScript の置き場所と、フォルダの間の依存の向きをチェックする。
import { stripTypeScriptTypes } from "node:module";
import { posix } from "node:path";

// Workers かブラウザが読み込むファイル。ここだけが、Gleam の関数を呼ぶ
const ENTRIES = new Set([
  "client/src/client/image_worker.ts",
  "client/src/client/main.ts",
  "server/src/server/api_worker.ts",
  "server/src/server/image_worker.ts",
]);
// 入口のほかに TypeScript を置けるフォルダ
const FOLDERS = ["client/src/client/gif/", "client/src/client/platform/", "server/src/server/platform/"];
// まだ移していないので、チェックしないファイル。移してなくなっても、ここに残っていてよい
const NOT_MOVED = new Set([
  "client/src/client/caption.ts",
  "client/src/client/color_table.ts",
  "client/src/client/frames.ts",
  "client/src/client/gif_reader.ts",
  "client/src/client/gif_writer.ts",
  "client/src/client/image_file.ts",
  "client/src/client/player.ts",
  "client/src/client/player_ffi.ts",
  "server/src/server/clock_ffi.ts",
  "server/src/server/database.ts",
  "server/src/server/gif_ffi.ts",
  "server/src/server/github.ts",
  "server/src/server/image_records.ts",
  "server/src/server/image_storage.ts",
  "server/src/server/image_upload.ts",
  "server/src/server/session.ts",
  "server/src/server/session_records.ts",
  "server/src/server/worker.ts",
]);
// パッケージの中で、import してよい相手。ここにないものからは、どれも import してよい
const ALLOWED = new Map([
  ["client/gif", ["gif"]],
  ["client/platform", ["platform", "gif"]],
  ["server/platform", ["platform"]],
  ["server/account", ["account", "platform"]],
  ["server/image", ["image", "platform", "delivery"]],
  ["server/delivery", ["delivery", "platform"]],
]);

// 「server/account/login」なら「account」、「server/api」なら「api」
const partOf = (module: string) => module.split("/")[1]?.replace(/\.\w+$/, "");

const withoutComments = (source: string) => source.replace(/\/\*[^]*?\*\/|(?<=^|\s)\/\/.*$/gm, "");

// 同じパッケージの中の、import している相手。module は「server/account/login」のような、src からの名前
function importedModules(module: string, path: string, source: string): string[] {
  const code = withoutComments(source);
  if (path.endsWith(".gleam")) return [...code.matchAll(/^import ([\w/]+)/gm)].map(([, name]) => name!);
  return [...code.matchAll(/\b(?:from|import)\s*\(?\s*["'`](\.[^"'`]*)["'`]/g)].map(([, name]) =>
    posix.join(posix.dirname(module), name!),
  );
}

// 実行時に .mjs から読み込む、Gleam で書いた関数と定数。型の値を作る関数と調べる関数は「Type$…」の形なので除く。
// Result は、中身の型が違っても tsc が見つけないので、除かずに断る
function calledFunctions(source: string): string[] {
  const code = withoutComments(stripTypeScriptTypes(source));
  const names = [...code.matchAll(/\b(?:import|export)\s*([^;"'`(]*?)\s*\bfrom\s*["'`][^"'`]*\.mjs["'`]/g)].flatMap(
    ([, clause]) => /^\{([^}]*)\}$/.exec(clause!)?.[1]?.split(",") ?? [clause!],
  );
  const dynamic = [...code.matchAll(/\bimport\s*\(\s*["'`][^"'`]*\.mjs["'`]\s*\)/g)].map(([call]) => call);
  return [...names.map((name) => name.trim().split(/\s+as\s+/)[0]!), ...dynamic].filter(
    (name) => name !== "" && !/^(?!Result\$)[A-Z]\w*\$\w/.test(name),
  );
}

// read には、パスからファイルを読む関数を渡す
export function checkStructure(files: string[], read: (path: string) => string): string[] {
  return files.flatMap((path) => {
    const [, name, module, extension] = /^(core|client|server)\/src\/(.+)\.(ts|gleam)$/.exec(path) ?? [];
    if (!name || !module || NOT_MOVED.has(path)) return [];
    const problems: string[] = [];
    const source = read(path);
    if (extension === "ts" && !ENTRIES.has(path)) {
      if (!FOLDERS.some((folder) => path.startsWith(folder))) {
        problems.push(`${path}: TypeScript は、入口のほかには ${FOLDERS.join("、")} だけに置く`);
      }
      problems.push(
        ...calledFunctions(source).map(
          (item) => `${path}: 入口のほかでは、Gleam の関数と Result を使わない（${item}）`,
        ),
      );
    }
    const allowed = ALLOWED.get(`${name}/${partOf(module)}`);
    for (const target of allowed ? importedModules(module, path, source) : []) {
      if (!target.startsWith(`${name}/`) || allowed!.includes(partOf(target)!)) continue;
      problems.push(`${path}: ${partOf(module)} から ${partOf(target)} を import しない`);
    }
    return problems;
  });
}
