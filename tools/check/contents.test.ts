import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { checkCommits, checkFile, checkWorkingFiles, findSecret, workingFiles } from "./contents.ts";

// 本物に見える値を、このファイルにそのまま書かない
const filler = "a1B2c3D4e5".repeat(8);
const TOKEN = `ghp_${filler.slice(0, 36)}`;

test("秘密情報を見つけ、行の番号を返す", () => {
  const cases = [
    `-----BEGIN ${"PRIVATE KEY"}-----`,
    `-----BEGIN OPENSSH ${"PRIVATE KEY"}-----`,
    TOKEN,
    `github_pat_${filler}`,
    `AKIA${"ABCD1234".repeat(2)}`,
    `AIza${filler.slice(0, 35)}`,
    `npm_${filler.slice(0, 36)}`,
    `xoxb-${filler.slice(0, 20)}`,
    `sk-${filler.slice(0, 30)}`,
    `https://discord.com/api/webhooks/123456/${filler.slice(0, 60)}`,
    `eyJ${filler.slice(0, 20)}.eyJ${filler.slice(0, 20)}.${filler.slice(0, 20)}`,
    `https://user:${filler.slice(0, 12)}@example.com/`,
    `CLIENT_SECRET=${filler.slice(0, 40)}`,
    `"apiToken": "${filler.slice(0, 40)}"`,
  ];
  for (const text of cases) assert.equal(findSecret(`one\ntwo\n${text}\n`)?.line, 3, text.slice(0, 12));
});

test("秘密情報ではないものを許可する", () => {
  const cases = [
    "const token = readToken(environment);",
    `"integrity": "sha512-${filler}=="`,
    "secret: ${{ secrets.EXAMPLE_TOKEN_FOR_STAGING }}",
    "const password = input.value;",
    "https://example.com/a:b/c@d",
    "uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
  ];
  for (const text of cases) assert.equal(findSecret(text), undefined, text);
});

test("ファイル名とファイルサイズで拒否する", () => {
  const read = () => Buffer.from("");
  for (const path of [".env", "server/.dev.vars", ".env.local", "a/key.pem", "id_ed25519"]) {
    assert.equal(checkFile(path, 1, read).length, 1, path);
  }
  assert.deepEqual(checkFile(".env.example", 1, read), []);
  assert.deepEqual(checkFile("a.ts", 500_000, read), []);
  assert.equal(checkFile("a.ts", 500_001, read).length, 1);
});

function repository(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "check-"));
  t.after(() => rmSync(root, { recursive: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) => {
    const names = ["-c", "user.name=a", "-c", "user.email=a@example.com"];
    const { status, stdout, stderr } = spawnSync("git", [...names, ...args], { cwd: root, env, encoding: "utf8" });
    assert.equal(status, 0, stderr);
    return stdout.trim();
  };
  const commit = (path: string, text: string, message = "a") => {
    writeFileSync(join(root, path), text);
    git("add", "--all");
    git("commit", "--quiet", "--message", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet");
  return { root, commit };
}

test("途中の commit で追加して削除した秘密情報を見つける", (t) => {
  const { root, commit } = repository(t);
  const base = commit("a.ts", "1\n");
  commit("a.ts", `// ${TOKEN}\n`);
  const tip = commit("a.ts", "2\n");
  const problems = checkCommits(root, tip, [base]);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /^a\.ts:1: /);
  assert.ok(!problems[0]!.includes(TOKEN));
  assert.deepEqual(checkCommits(root, tip, [tip]), []);
});

test("commit メッセージの秘密情報を見つける", (t) => {
  const { root, commit } = repository(t);
  const base = commit("a.ts", "1\n");
  assert.equal(checkCommits(root, commit("a.ts", "2\n", TOKEN), [base]).length, 1);
});

test("まだ commit していないファイルもチェックし、Git が無視するファイルはチェックしない", (t) => {
  const { root, commit } = repository(t);
  commit(".gitignore", "build\n");
  writeFileSync(join(root, "build"), TOKEN);
  writeFileSync(join(root, "new.ts"), TOKEN);
  assert.equal(checkWorkingFiles(root, workingFiles(root)).length, 1);
});
