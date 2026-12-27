import assert from "node:assert/strict";
import { test } from "node:test";
import { readVersions } from "./versions.ts";

const read = (path: string, text: string) => readVersions([path], () => text);
const names = ({ targets }: ReturnType<typeof read>) => targets.map(({ name, version }) => `${name} ${version}`);

const entry = (key: string) => `  ${key}:\n    resolution: {integrity: sha512-00}\n    engines: {node: '>=14'}\n`;
const lockfile = (...entries: string[]) =>
  `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    devDependencies: {}\n\npackages:\n\n${entries.join("\n")}\nsnapshots:\n\n  a@1.0.0: {}\n`;

test("pnpm-lock.yaml の全部のパッケージを読む", () => {
  const found = read(
    "pnpm-lock.yaml",
    lockfile(entry("'@types/node@26.0.0'"), entry("a@1.0.0"), entry("b@2.0.0-rc.1")),
  );
  assert.deepEqual(names(found), ["@types/node 26.0.0", "a 1.0.0", "b 2.0.0-rc.1"]);
  assert.deepEqual(found.unread, []);
});

test("pnpm-lock.yaml に読み取れないものがあれば知らせる", () => {
  const git = "  a@https://example.com/a.git:\n    resolution: {commit: 00}\n";
  assert.notDeepEqual(read("pnpm-lock.yaml", lockfile(git)).unread, []);
  // 件数の不一致
  assert.notDeepEqual(read("pnpm-lock.yaml", lockfile(entry("a@1.0.0"), "  b@1.0.0:\n")).unread, []);
  // 1 つのファイルに 2 つの文書がある
  const text = lockfile(entry("a@1.0.0"));
  assert.notDeepEqual(read("pnpm-lock.yaml", `${text}---\n${text}`).unread, []);
  assert.notDeepEqual(read("pnpm-lock.yaml", "").unread, []);
});

const gleam = (name: string, source: string) =>
  `  { name = "${name}", version = "1.2.3", build_tools = ["gleam"], requirements = [], source = "${source}" },\n`;

test("manifest.toml の、開発用も含む Hex のパッケージを読む", () => {
  const text = `packages = [\n${gleam("core", "local")}${gleam("gleeunit", "hex")}]\n\n[requirements]\n`;
  const found = readVersions(["core/manifest.toml", "client/manifest.toml"], () => text);
  assert.deepEqual(names(found), ["gleeunit 1.2.3"]);
  assert.deepEqual(found.unread, []);
});

test("manifest.toml に読み取れないものがあれば知らせる", () => {
  assert.notDeepEqual(read("manifest.toml", `packages = [\n${gleam("a", "git")}]\n`).unread, []);
  assert.notDeepEqual(read("manifest.toml", "packages = []\n").unread, []);
});

test("mise.toml のツールを読み、知らないツールは知らせる", () => {
  const found = read("mise.toml", '[tools]\nerlang = "29.2"\nnode = "26.15.1"\n');
  assert.deepEqual(names(found), ["erlang 29.2", "node 26.15.1"]);
  assert.deepEqual(found.unread, []);
  for (const line of ['other = "1.0.0"', 'node = "latest"', "[env]"]) {
    assert.equal(read("mise.toml", `[tools]\n${line}\n`).unread.length, 1, line);
  }
});

const SHA = "0".repeat(40);
const workflow = (...lines: string[]) => read(".github/workflows/a.yml", lines.join("\n"));

test("workflow の Actions、Node、mise を読む", () => {
  const found = workflow(
    `      - uses: actions/checkout@${SHA} # v7.0.1`,
    `        uses: github/codeql-action/init@${SHA} # v4.0.0`,
    "          node-version: 26.15.1",
    "          VERSION: 2026.12.17",
    '            "https://github.com/jdx/mise/releases/download/v$VERSION/$file"',
  );
  assert.deepEqual(names(found), [
    "actions/checkout 7.0.1",
    "github/codeql-action 4.0.0",
    "node 26.15.1",
    "mise 2026.12.17",
  ]);
  assert.equal(found.targets[0]?.commit, SHA);
  assert.deepEqual(found.unread, []);
});

test("同じリポジトリの workflow の呼び出しは、バージョンがなくてよい", () => {
  const found = workflow("    uses: ./.github/workflows/check.yml");
  assert.deepEqual(found, { targets: [], unread: [] });
});

test("バージョンがわからない Actions と mise を知らせる", () => {
  for (const line of [
    `- uses: actions/checkout@${SHA}`,
    `- uses: actions/checkout@${SHA} # v7`,
    "- uses: actions/checkout@v7.0.1",
    `- { uses: actions/checkout@${SHA} }`,
    `- "uses": actions/checkout@${SHA} # v7.0.1`,
    // 中の Actions を読まないので、認めない
    "- uses: ./.github/actions/install",
    "uses: ./.github/workflows/../actions/a.yml",
    "uses: other/repository/.github/workflows/check.yml@main",
    "node-version: 26",
    "curl https://github.com/jdx/mise/releases/latest",
  ]) {
    assert.equal(workflow(line).unread.length, 1, line);
  }
});
