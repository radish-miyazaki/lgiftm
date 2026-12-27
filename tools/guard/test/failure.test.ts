import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { all, passed, Repo, run, staged, stopped } from "./helper.ts";

describe("検査を終えられないときは止める", () => {
  test("手元の資料が見つからない", () => {
    const repo = staged();
    renameSync(repo.papers, `${repo.papers}-moved`);
    all(repo, "資料を読めません");
  });
  test("手元の資料が空", () => {
    const repo = staged();
    renameSync(repo.papers, `${repo.papers}-moved`);
    mkdirSync(repo.papers);
    all(repo, "資料が見つかりません");
  });
  test("手元の資料の 1 つが読めない", () => {
    const repo = staged();
    chmodSync(join(repo.papers, "TALE.md"), 0);
    all(repo, "資料を読めません");
  });
  test("設定がない", () => {
    const repo = staged();
    repo.ok("config", "--remove-section", "guard");
    all(repo, "設定がありません");
  });
  test("Git hook が入っていないか、書き換わっているとき、Claude Code の commit と push を断る", () => {
    const repo = staged();
    writeFileSync(join(repo.dir, ".git/hooks/pre-push"), "#!/bin/sh\nexit 0\n");
    stopped(repo.claude("git commit -m x"), "書き換わっている", 2);
    stopped(repo.claude("git push origin HEAD:topic"), "書き換わっている", 2);
  });
  test("core.hooksPath が設定されているとき、Claude Code の commit を断る", () => {
    const repo = staged();
    repo.ok("config", "core.hooksPath", "/dev/null");
    stopped(repo.claude("git commit -m x"), "core.hooksPath", 2);
  });
});

test("別の worktree でも検査が動く", () => {
  const repo = new Repo();
  const other = join(repo.root, "other");
  repo.ok("worktree", "add", "-q", "-b", "other", other);
  writeFileSync(join(other, "memo.md"), "dummy\n");
  run(other, "git", ["add", "memo.md"]);
  stopped(run(other, "git", ["commit", "-qm", "変更"]), "memo.md");
  run(other, "git", ["rm", "-qf", "memo.md"]);
  passed(run(other, "git", ["commit", "-q", "--allow-empty", "-m", "空"]));
});

test("設置は、別の hook を上書きしない", () => {
  const repo = new Repo();
  writeFileSync(join(repo.dir, ".git/hooks/pre-push"), "#!/bin/sh\nexit 0\n");
  stopped(repo.install(), "別の Git hook");
});

test("端末のない所では、設置も承認もできない", { skip: process.stdout.isTTY }, () => {
  const repo = new Repo();
  for (const args of [["install", repo.papers], ["approve"]]) {
    const r = spawnSync("node", ["tools/guard/main.ts", ...args], { cwd: repo.dir, encoding: "utf8", detached: true });
    stopped({ code: r.status ?? -1, text: r.stderr }, "オーナーが端末で");
  }
});

test("入口を変えて入れ直しても、前の版の worktree で検査が動く", () => {
  const repo = new Repo();
  const other = join(repo.root, "other");
  repo.ok("worktree", "add", "-q", "-b", "other", other);
  appendFileSync(join(repo.dir, "tools/guard/entry.sh"), "# 新しい版\n");
  passed(repo.install());
  passed(run(other, "sh", ["tools/guard/claude.sh"], { input: JSON.stringify({ tool_name: "Bash", cwd: other, tool_input: { command: "git commit --allow-empty -m x" } }) }));
});
