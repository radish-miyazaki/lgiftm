import assert from "node:assert/strict";
import { test } from "node:test";
import { checkMise } from "./mise.ts";

const A = "a".repeat(64);
const workflow = (version: string, hash: string, path = "a.yml") => ({
  path,
  text: `        env:\n          VERSION: ${version}\n          SHA256: ${hash}\n        run: curl https://github.com/jdx/mise/releases\n`,
});

test("mise のバージョンとハッシュが、全部の workflow で同じなら成功にする", () => {
  const other = { path: "other.yml", text: "VERSION: 1\n" };
  assert.deepEqual(checkMise([workflow("2026.12.17", A), other]), []);
  assert.deepEqual(checkMise([workflow("2026.12.17", A), workflow("2026.12.17", A, "b.yml"), other]), []);
});

test("バージョンかハッシュの片方だけでも違えば失敗にする", () => {
  for (const different of [workflow("2026.12.18", A, "b.yml"), workflow("2026.12.17", "b".repeat(64), "b.yml")]) {
    const problems = checkMise([workflow("2026.12.17", A), different]);
    assert.equal(problems.length, 2);
    assert.match(problems[1] ?? "", /^b\.yml: .*違う/);
  }
});

test("バージョンかハッシュを 1 つに決められなければ失敗にする", () => {
  const { path, text } = workflow("2026.12.17", A);
  for (const broken of [
    text.replace(/VERSION.*/, ""),
    text.replace(/SHA256.*/, ""),
    text.replace(A, "abc"),
    text.replace("2026.12.17", "latest"),
    text + text,
  ]) {
    assert.match(checkMise([{ path, text: broken }])[0] ?? "", /読み取れない/);
  }
});
