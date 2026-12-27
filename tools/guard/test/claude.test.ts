import { rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, test } from "node:test";
import { claudeSetup } from "./claude-setup.ts";
import { passed, STORY, stopped } from "./helper.ts";

const { repo, good } = claudeSetup();

describe("実行の前に断る、ほかの操作", () => {
  test("別の場所からの push", () => stopped(repo.claude("git push origin main", repo.root), "このリポジトリの中", 2));
  test("hook の入口をファイルの編集で書き換える", () => {
    for (const path of [".git/hooks/pre-push", ".git/config"]) stopped(repo.event({ tool_name: "Edit", cwd: repo.dir, tool_input: { file_path: join(repo.dir, path) } }), "書き換えよう", 2);
  });
  test("リポジトリの中に文書を書く。設定がなくても断る", () => {
    const write = (path: string) => repo.event({ tool_name: "Write", cwd: repo.dir, tool_input: { file_path: path, content: "" } });
    repo.ok("config", "--rename-section", "guard", "saved");
    try {
      for (const path of ["memo.md", "src/MEMO.txt", "docs/a.ts", "CLAUDE.md", ".claude/agents/a.md", "a.png", "README.md"]) stopped(write(join(repo.dir, path)), "文書は、このリポジトリの外", 2);
      stopped(write("memo.md"), "文書は、このリポジトリの外", 2);
      for (const path of [join(repo.dir, "src/a.ts"), join(repo.dir, ".claude/settings.local.json"), join(repo.root, "memo.md")]) passed(write(path));
    } finally {
      repo.ok("config", "--rename-section", "saved", "guard");
    }
  });
  test("staged の文書", () => {
    repo.write("memo.md", "dummy\n");
    repo.ok("add", "memo.md");
    stopped(repo.claude("git commit -m x"), "memo.md", 2);
    repo.reset();
  });
  test("Claude Code の hook を外す編集", () => {
    const file = join(repo.dir, ".claude/settings.json");
    const event = (tool_name: string, tool_input: object) => repo.event({ tool_name, cwd: repo.dir, tool_input: { file_path: file, ...tool_input } });
    stopped(event("Write", { content: "{}" }), "hook を外そう", 2);
    stopped(event("Edit", { old_string: "tools/guard/claude.sh", new_string: "x" }), "hook を外そう", 2);
    stopped(event("Edit", { old_string: "{", new_string: '{ "disableAllHooks": true,' }), "書き換えよう", 2);
    passed(event("Edit", { old_string: "30", new_string: "20" }));
  });
  test("送る commit の文書", () => {
    repo.sneak("memo.md", "dummy\n");
    stopped(repo.claude("git push origin HEAD:topic"), "memo.md", 2);
    repo.reset();
  });
});

describe("通す", () => {
  const fine = [
    "ls -la",
    "git status",
    "git commit -m '動きの計算を足す'",
    'git commit -m "$(cat <<\'EOF\'\n動きの計算を足す\n\n- `core` を分けた\nEOF\n)"',
    "git commit --amend --no-edit",
    "git add -A && git commit -qm x && git push origin HEAD:topic",
    "rtk git push -u origin main",
    "git push --dry-run -n origin main",
    "git log --oneline -n 5",
    "git config --get core.hooksPath",
    "git config user.name",
    "cat .git/config",
    "grep -rn -- --no-verify src",
    "echo 'it''s fine' # it's a comment",
    `gh pr create --title x --body-file ${good}`,
    "gh pr create --title '動き' --body '`core` を分けた。$5 の例'",
    "gh pr view 1 --json body",
    "gh api repos/a/b/pulls",
    "for f in a b; do echo $f; done",
    "node --test src",
    "x=$(git rev-parse HEAD); echo ${x:0:7}",
    'git commit -m "$(cat <<\'EOF\'\nDon\'t stop\n\n1) 先に読む :)\n5" の画面\nEOF\n)"',
    "x=$( # it's a comment\nls); git status",
    "echo $((1 << 3)) && git status",
    "git commit -m '検査を .git/hooks に置く'",
    "git blame a.ts -- .git/hooks/x",
    "sed -n 1,20p .git/config",
    'git -c "user.name=$N" log',
    "npx foo --no-verbose",
    'git push -u origin "$(git branch --show-current)"',
    'cd "$(git rev-parse --show-toplevel)" && git push origin main',
    'gh pr create --title x --head "$(git branch --show-current)" --body y',
    `cat > ${join(repo.root, "new.txt")} <<'EOF'\n動きを足した\nEOF\ngh pr create --title x --body-file ${join(repo.root, "new.txt")}`,
    `echo 動き > ${join(repo.root, "new.txt")}; gh pr edit 1 --body-file ${join(repo.root, "new.txt")}`,
    `gh pr create --title x --body "$(cat ${good})"`,
    `gh pr create --title x --body-file - < ${good}`,
    `cat ${good} | gh pr comment 1 --body-file -`,
    "git push --force-with-lease=topic:$(git rev-parse origin/main) origin HEAD:topic",
    'gh pr comment 3 --body "直した: $(git rev-parse --short HEAD)"',
    "gh pr merge $N --squash",
    "gh run rerun $ID",
    "gh pr close $N",
    'gh repo clone a/b "$TMPDIR/b"',
    'gh api -X GET search/issues -f q="$Q"',
    "gh api graphql -f query='query($n: Int!) { x(n: $n) { y } }' -F n=$N",
    'gh api "repos/a/b/issues/$N/comments" -f body=動き',
    `echo "--- ${["", "Users", "someone", "x"].join("/")}"; gh pr edit 1 --add-label bug`,
    "gh pr view 1 | xargs echo",
    "find .git -name x",
    "node --test tools/guard/test/claude.test.ts",
    "cd tools/guard && node --test",
  ];
  for (const command of fine) test(command.replaceAll(repo.root, ""), () => passed(repo.claude(command)));
  test("一時フォルダのファイルを、変数で指す", () => {
    const file = join(process.env.TMPDIR ?? "/tmp", `guard-story-${process.pid}.txt`);
    writeFileSync(file, STORY);
    try {
      stopped(repo.claude('gh pr create --title x --body-file "$TMPDIR/' + basename(file) + '"'), "同じ文章", 2);
      stopped(repo.claude('TMPDIR=/x; gh pr create --title x --body-file "$TMPDIR/' + basename(file) + '"'), "読めない", 2);
      writeFileSync(file, "動きを足した。\n");
      passed(repo.claude('gh pr create --title x --body-file "${TMPDIR}/' + basename(file) + '"'));
    } finally {
      rmSync(file);
    }
  });
  test("止まった後に、staged から外してやり直す", () => {
    repo.write("memo.md", "dummy\n");
    repo.write("b.ts", "export {};\n");
    repo.ok("add", "memo.md", "b.ts");
    for (const c of ["git restore --staged memo.md && git commit -m x", "git reset -q && git add b.ts && git commit -m x", "git rm --cached memo.md; git commit -m x", "git commit -m x b.ts"]) passed(repo.claude(c));
    repo.reset();
  });
  test("HEAD ではない ref の push と、削除", () => {
    repo.ok("checkout", "-qB", "bad");
    repo.sneak("memo.md", "dummy\n");
    for (const c of ["git push origin main", "git push origin --delete old", "git push origin :old", "git reset --soft main && git commit -m x && git push origin HEAD:topic"]) passed(repo.claude(c));
    stopped(repo.claude("git push origin bad"), "memo.md", 2);
    repo.reset();
  });
  test("仕組みの変更の上に積んだ branch の、追跡用の ref での混ざり", () => {
    repo.ok("checkout", "-qB", "stack");
    repo.sneak("tools/guard/test/extra.ts", "export {};\n");
    repo.sneak("src/a.ts", "export {};\n");
    passed(repo.claude("git push origin stack"));
    repo.reset();
  });
  test("ほかのファイルの編集", () => passed(repo.event({ tool_name: "Write", cwd: repo.dir, tool_input: { file_path: join(repo.dir, "src/a.ts"), content: "" } })));
});
