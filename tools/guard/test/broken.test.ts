import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { all, commit, onlyGit, passed, push, staged, stopped } from "./helper.ts";

describe("検査が動かないときは止める", () => {
  test("検査のスクリプトが壊れている", () => {
    const repo = staged();
    repo.write("tools/guard/claude.ts", "export const broken = ;\n");
    passed(repo.approve());
    stopped(commit(repo), "SyntaxError|ERR_");
    repo.ok("commit", "-q", "--no-verify", "-m", "変更");
    stopped(push(repo), "SyntaxError|ERR_");
    onlyGit(repo, "検査を呼べない");
  });
  test("検査のスクリプトがない branch", () => {
    const repo = staged();
    renameSync(join(repo.dir, "tools"), join(repo.dir, "gone"));
    stopped(commit(repo), "検査のスクリプトがない");
    repo.ok("commit", "-q", "--no-verify", "-m", "変更");
    stopped(push(repo), "検査のスクリプトがない");
  });
  test("承認していない検査のスクリプト", () => {
    const repo = staged();
    repo.write("tools/guard/main.ts", "process.exit(0);\n");
    stopped(commit(repo), "承認されたものと違い");
    repo.ok("commit", "-q", "--no-verify", "-m", "変更");
    stopped(push(repo), "承認されたものと違い");
    passed(repo.approve());
    passed(push(repo));
  });
  test("読み込まれないファイルを足した検査", () => {
    const repo = staged();
    repo.write("tools/guard/extra.ts", "export {};\n");
    stopped(commit(repo), "承認されたものと違い");
    stopped(repo.claude("git commit -m x"), "承認されたものと違い", 2);
  });
  test("時間切れ", () => {
    const repo = staged();
    all(repo, "時間内に終わりません", { GUARD_TIME_LIMIT_MS: "1" });
  });
  test("git が返ってこない", () => {
    const repo = staged();
    const bin = join(repo.root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), "#!/bin/sh\nexec sleep 30\n");
    chmodSync(join(bin, "git"), 0o755);
    onlyGit(repo, "時間内に終わりません", { GUARD_TIME_LIMIT_MS: "500", PATH: `${bin}:${process.env.PATH}` });
  });
  test("検査が返ってこない", () => {
    const repo = staged();
    repo.write("tools/guard/main.ts", "setInterval(() => {}, 1000);\n");
    onlyGit(repo, "検査を呼べない", { GUARD_ENTRY_LIMIT: "1" });
  });
  test("検査を呼べないときも、ファイルの編集はできる", () => {
    const repo = staged();
    repo.write("tools/guard/shell.ts", "export const broken = ;\n");
    passed(repo.event({ tool_name: "Edit", cwd: repo.dir, tool_input: { file_path: join(repo.dir, "tools/guard/git.ts"), new_string: 'run("git push"); "tool_name":"Bash"' } }));
    passed(repo.event({ tool_name: "Bash", cwd: "/x/git/work", tool_input: { command: "ls" } }));
    stopped(repo.event({ tool_name: "Bash", cwd: "/x", tool_input: { command: 'echo "tool_name\": \"Edit\"";git push' } }), "検査を呼べない", 2);
  });
  test("node がない", () => {
    const repo = staged();
    stopped(commit(repo, { PATH: "/usr/bin:/bin" }), "node");
    onlyGit(repo, "検査を呼べない", { PATH: "/usr/bin:/bin" });
  });
});
