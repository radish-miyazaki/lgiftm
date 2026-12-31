// 実行時の依存が、許可したパッケージだけかをチェックする。間接の依存も含める。開発用の依存は対象にしない。
import { stripTypeScriptTypes } from "node:module";
import { withoutComments } from "./comments.ts";

const ALLOWED = new Set([
  "gleam_erlang",
  "gleam_javascript",
  "gleam_json",
  "gleam_otp",
  "gleam_stdlib",
  "houdini",
  "lustre",
]);
// リポジトリの中のパッケージ
const LOCAL = new Map([["core", "../core"]]);

// checksum は、配布されたファイルの SHA-256
type Package = { requirements: string[]; source: string; path: string | undefined; checksum: string | undefined };

const PACKAGE =
  /^\s*\{ name = "(\w+)", .*\brequirements = \[([^\]]*)\], .*\bsource = "(\w+)"(?:, path = "([^"]*)")?(?:, outer_checksum = "([0-9A-F]{64})")?.*\},?$/;

// manifest.toml は gleam が生成するので、1 行に 1 つのパッケージがある
export function readManifest(manifest: string): { packages: Map<string, Package>; unread: string[] } {
  const list = /^packages = \[\n([^]*?)^\]/m.exec(manifest)?.[1];
  const packages = new Map<string, Package>();
  if (list === undefined) return { packages, unread: ["packages がない"] };
  const unread: string[] = [];
  for (const line of list.split("\n").filter((text) => text.trim() !== "")) {
    const [, name, requirements, source, path, checksum] = PACKAGE.exec(line) ?? [];
    if (!name || requirements === undefined || !source) unread.push(line.trim());
    else {
      const names = [...requirements.matchAll(/"(\w+)"/g)].map(([, n]) => n!);
      packages.set(name, { requirements: names, source, path, checksum });
    }
  }
  return { packages, unread };
}

// direct は、gleam.toml の dependencies にある名前
export function checkGleamPackages(where: string, direct: string[], manifest: string): string[] {
  const { packages, unread } = readManifest(manifest);
  const problems = unread.map((line) => `${where}/manifest.toml: 読み取れない行がある（${line}）`);
  const queue = [...direct];
  const seen = new Set<string>();
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    if (seen.has(name)) continue;
    seen.add(name);
    const found = packages.get(name);
    if (!found) {
      problems.push(`${where}: ${name} が manifest.toml にない`);
      continue;
    }
    const isAllowed =
      found.source === "local" ? LOCAL.get(name) === found.path : found.source === "hex" && ALLOWED.has(name);
    if (!isAllowed) problems.push(`${where}: 許可していない実行時の依存がある（${name}、取得元は ${found.source}）`);
    queue.push(...found.requirements);
  }
  return problems;
}

const NPM_RUNTIME = [
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
  "bundleDependencies",
  "bundledDependencies",
];

export function checkNpmPackages(path: string, text: string): string[] {
  const json = JSON.parse(text) as Record<string, unknown>;
  return NPM_RUNTIME.filter((key) => key in json).map(
    (key) => `${path}: ${key} は使わない。npm のパッケージは devDependencies だけに置く`,
  );
}

const IMPORT = /\bfrom\s*(["'`])(?<from>[^"'`]*)\1|\bimport\s*(?<call>\(?)\s*(?:(["'`])(?<path>[^"'`]*)\4)?/g;
const BUILT_IN = /^(?:\.\.?\/|node:|cloudflare:)/;

// 型だけの import は、実行時に残らないので対象にしない
export function checkImports(path: string, source: string): string[] {
  const code = withoutComments(stripTypeScriptTypes(source));
  return [...code.matchAll(IMPORT)].flatMap(({ groups }) => {
    const target = groups?.from ?? groups?.path;
    if (target !== undefined) {
      return BUILT_IN.test(target) ? [] : [`${path}: npm のパッケージを実行時に import しない（${target}）`];
    }
    return groups?.call ? [`${path}: import() には、文字列でパスを書く`] : [];
  });
}
