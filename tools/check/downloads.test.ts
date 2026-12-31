import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { checkDownloads } from "./downloads.ts";

// Git の hook から動かすと、GIT_DIR などが本物のリポジトリを指していることがある。一時的なリポジトリだけを使うように消す
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];

const checksumOf = (content: string) => createHash("sha256").update(content).digest("hex").toUpperCase();
const fileOf = (content: string) => `${checksumOf(content)}.tar`;
const entry = (name: string, source: string) =>
  `  { name = "${name}", version = "1.0.0", build_tools = ["gleam"], requirements = [], ${source} },`;
// 配布されたファイルの中身は、依存の名前と同じ文字列にする
const hex = (name: string, checksum = checksumOf(name)) =>
  entry(name, `otp_app = "${name}", source = "hex", outer_checksum = "${checksum}"`);
const manifest = (...entries: string[]) => `packages = [\n${entries.join("\n")}\n]\n\n[requirements]\n`;

const CORE = manifest(hex("shared"), hex("only_core"));
const SERVER = manifest(entry("core", 'source = "local", path = "../core"'), hex("shared"), hex("only_server"));
const NAMES = ["shared", "only_core", "only_server"];
const FILES = Object.fromEntries(NAMES.map((name) => [fileOf(name), name]));
const HINT = /^manifest\.toml を手で書き換えて合わせずに/;

function folder(t: TestContext): string {
  const path = mkdtempSync(join(tmpdir(), "downloads-"));
  t.after(() => rmSync(path, { recursive: true }));
  return path;
}

// manifest.toml を commit したリポジトリを作る
function repository(t: TestContext, manifests: Record<string, string>): string {
  const root = folder(t);
  const git = (...args: string[]) => {
    const names = ["-c", "user.name=a", "-c", "user.email=a@example.com"];
    const { status, stdout, stderr } = spawnSync("git", [...names, ...args], { cwd: root, encoding: "utf8" });
    assert.equal(status, 0, stderr);
    return stdout.trim();
  };
  git("init", "--quiet");
  for (const [name, text] of Object.entries(manifests)) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, "manifest.toml"), text);
  }
  git("add", "--all");
  git("update-ref", "HEAD", git("commit-tree", "-m", "a", git("write-tree")));
  return root;
}

function downloaded(t: TestContext, files: Record<string, string>): string {
  const path = folder(t);
  for (const [file, content] of Object.entries(files)) writeFileSync(join(path, file), content);
  return path;
}

test("ダウンロードしたものが、全部の manifest.toml を合わせたものと同じなら成功する", (t) => {
  const root = repository(t, { core: CORE, server: SERVER });
  assert.deepEqual(checkDownloads(root, ["core", "server"], downloaded(t, FILES)), { count: 3, problems: [] });
});

test("足りないもの、余分なもの、中身が名前と違うものを見つける", (t) => {
  const root = repository(t, { core: CORE, server: SERVER });
  const check = (files: Record<string, string>) => {
    const { problems } = checkDownloads(root, ["core", "server"], downloaded(t, files));
    assert.match(problems.at(-1) ?? "", HINT);
    return problems.slice(0, -1);
  };
  const missing = (name: string) => `${name}: manifest.toml にある ${fileOf(name)} をダウンロードしていない`;
  assert.deepEqual(check({}), NAMES.map(missing));
  for (const name of NAMES) {
    const others = Object.fromEntries(Object.entries(FILES).filter(([file]) => file !== fileOf(name)));
    assert.deepEqual(check(others), [missing(name)]);
    assert.deepEqual(check({ ...FILES, [fileOf(name)]: "other" }), [
      `${fileOf(name)}: 中身の SHA-256 が名前と違う（${checksumOf("other")}）`,
    ]);
  }
  for (const file of [fileOf("other"), "shared-1.0.0.tar", checksumOf("shared"), "other.txt"]) {
    assert.deepEqual(check({ ...FILES, [file]: "other" }), [`${file}: manifest.toml にないものをダウンロードした`]);
  }
});

test("作業フォルダの manifest.toml が書き換わっても、commit にあるものと比べる", (t) => {
  const root = repository(t, { core: CORE });
  const files = { [fileOf("shared")]: "shared", [fileOf("only_core")]: "only_core" };
  const changed = { [fileOf("shared")]: "shared", [fileOf("other")]: "other" };
  writeFileSync(join(root, "core/manifest.toml"), manifest(hex("shared"), hex("only_core", checksumOf("other"))));
  assert.deepEqual(checkDownloads(root, ["core"], downloaded(t, files)).problems, []);
  assert.equal(checkDownloads(root, ["core"], downloaded(t, changed)).problems.length, 3);
});

test("manifest.toml から SHA-256 を読み取れないときは失敗する", (t) => {
  const empty = folder(t);
  const check = (text: string) => checkDownloads(repository(t, { server: text }), ["server"], empty).problems;
  const broken = [
    hex("gleam_json", "BB"),
    hex("gleam_json", "b".repeat(64)),
    entry("gleam_json", 'source = "hex"'),
    entry("gleam_json", 'source = "git", repo = "https://example.com/json.git", commit = "00"'),
  ];
  for (const line of broken) {
    assert.deepEqual(check(manifest(line)), ["server/manifest.toml: gleam_json の SHA-256 がない"]);
  }
  assert.equal(check("").length, 1);
  assert.equal(check(manifest('  { name = "a" },')).length, 1);
});

test("保存先を読めないときは、そのパスを知らせる", (t) => {
  const root = repository(t, { core: CORE });
  const path = folder(t);
  const check = (target: string) => checkDownloads(root, ["core"], target).problems;
  assert.deepEqual(check(join(path, "none")), [`gleam の保存先を読めない（${join(path, "none")}）`]);
  mkdirSync(join(path, "inner"));
  assert.deepEqual(check(path), [`gleam の保存先を読めない（${join(path, "inner")}）`]);
});

test("問題があれば、終了コードを 1 にする", (t) => {
  const root = repository(t, { core: CORE, client: manifest(), server: SERVER });
  // main.ts は自分のあるリポジトリを読むので、GIT_DIR で一時的なリポジトリに向ける
  const env = { ...process.env, GIT_DIR: join(root, ".git") };
  const { [fileOf("shared")]: _, ...files } = FILES;
  const args = [join(import.meta.dirname, "main.ts"), "downloads", downloaded(t, files)];
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { encoding: "utf8", env });
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /^shared: manifest\.toml にある [0-9A-F]{64}\.tar をダウンロードしていない$/m);
});
