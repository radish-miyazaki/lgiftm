import { beforeEach, describe, test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { passed, Repo, run, STORY, stopped } from "./helper.ts";

const repo = new Repo();
beforeEach(() => {
  repo.reset();
  repo.ok("checkout", "-qB", "topic");
});
const push = (...args: string[]) => repo.git("push", "-q", "origin", ...args);

describe("push で断る", () => {
  test("検査を飛ばして commit した文書", () => {
    repo.sneak("memo.md", "dummy\n");
    stopped(push("topic"), "memo.md");
  });
  test("足してすぐ消した文書", () => {
    repo.sneak("memo.md", "dummy\n");
    repo.ok("rm", "-q", "memo.md");
    repo.ok("commit", "-qm", "消す");
    stopped(push("topic"), "memo.md");
  });
  test("名前を変えた文書", () => {
    repo.sneak("a.ts", "export {};\n");
    repo.ok("mv", "a.ts", "a.md");
    repo.ok("commit", "-q", "--no-verify", "-m", "変更");
    stopped(push("topic"), "a.md");
  });
  test("資料の文章が入ったメッセージ", () => {
    repo.sneak("a.ts", "export {};\n", STORY);
    stopped(push("topic"), "メッセージ.*同じ文章");
  });
  test("名前の違う branch への push", () => {
    repo.sneak("memo.md", "dummy\n");
    stopped(push("HEAD:refs/heads/other"), "memo.md");
  });
  test("force push", () => {
    repo.sneak("a.ts", "export {};\n");
    passed(push("topic:forced"));
    repo.ok("reset", "-q", "--hard", "main");
    repo.sneak("memo.md", "dummy\n");
    stopped(push("--force", "topic:forced"), "memo.md");
  });
  test("複数の ref のうち 1 つ", () => {
    repo.ok("branch", "-f", "good", "main");
    repo.sneak("memo.md", "dummy\n");
    stopped(push("good", "topic"), "memo.md");
    stopped(push("--all"), "memo.md");
  });
  test("軽いタグと、注釈つきのタグ", () => {
    repo.sneak("memo.md", "dummy\n");
    repo.ok("tag", "-f", "light");
    repo.ok("tag", "-f", "-a", "-m", "タグ", "heavy");
    stopped(push("light"), "memo.md");
    stopped(push("heavy"), "memo.md");
    repo.ok("tag", "-d", "light", "heavy");
  });
  test("タグの文章", () => {
    repo.ok("tag", "-f", "-a", "-m", STORY, "tale");
    stopped(push("tale"), "同じ文章");
    repo.ok("tag", "-d", "tale");
  });
  test("commit ではないタグ", () => {
    repo.write("x", "dummy\n");
    repo.ok("tag", "-f", "blob", repo.ok("hash-object", "-w", "x"));
    stopped(push("blob"), "commit ではない");
    repo.ok("tag", "-d", "blob");
  });
  test("merge した側の branch にある文書", () => {
    repo.ok("checkout", "-qB", "side");
    repo.sneak("memo.md", "dummy\n");
    repo.ok("rm", "-q", "memo.md");
    repo.ok("commit", "-qm", "消す");
    repo.ok("checkout", "-q", "topic");
    repo.sneak("a.ts", "export {};\n");
    repo.ok("merge", "-q", "--no-verify", "--no-edit", "side");
    stopped(push("topic"), "memo.md");
  });
  test("merge commit だけに入れた文書", () => {
    repo.ok("checkout", "-qB", "side");
    repo.sneak("b.ts", "export const b = 1;\n");
    repo.ok("checkout", "-q", "topic");
    repo.sneak("a.ts", "export {};\n");
    repo.ok("merge", "-q", "--no-commit", "--no-ff", "side");
    repo.write("memo.md", "dummy\n");
    repo.ok("add", "memo.md");
    repo.ok("commit", "-q", "--no-verify", "-m", "まとめる");
    stopped(push("topic"), "memo.md");
  });
  test("手元の追跡用の ref が進んでいる", () => {
    repo.sneak("memo.md", "dummy\n");
    repo.ok("update-ref", "refs/remotes/origin/topic", "HEAD");
    stopped(push("topic:fresh"), "memo.md");
    repo.ok("update-ref", "-d", "refs/remotes/origin/topic");
  });
  test("replace で隠した文書", () => {
    repo.sneak("memo.md", "dummy\n");
    const bad = repo.ok("rev-parse", "HEAD");
    repo.ok("replace", "-f", bad, "main");
    stopped(push(`${bad}:refs/heads/fresh`), "memo.md");
    repo.ok("replace", "-d", bad);
  });
  test("承認していない許可リスト", () => {
    repo.sneak("tools/guard/allowlist.json", JSON.stringify({ pinned: {}, extensions: ["md"], files: [] }));
    repo.sneak("memo.md", "dummy\n");
    stopped(push("topic"), "承認されたものと違い");
  });
  test("commit を分けて混ぜた、検査の仕組みと機能の変更", () => {
    repo.sneak("tools/guard/test/extra.ts", "export {};\n");
    repo.sneak("src/a.ts", "export const a = 1;\n");
    stopped(push("topic"), "混ざっている");
  });
  test("branch の名前", () => {
    repo.ok("branch", "-f", "papers-for-test", "main");
    stopped(push("papers-for-test"), "手元の名前");
    repo.ok("branch", "-D", "papers-for-test");
  });
  test("別の場所に読み替えられる送り先", () => {
    repo.sneak("memo.md", "dummy\n");
    const other = join(repo.root, "real.git");
    run(repo.root, "git", ["init", "-q", "--bare", other]);
    const fake = join(repo.root, "fake.git");
    run(repo.root, "git", ["init", "-q", "--bare", fake]);
    repo.ok("push", "-q", "--no-verify", fake, "topic");
    repo.ok("config", `url.${fake}.insteadOf`, other);
    repo.ok("config", `url.${other}.pushInsteadOf`, "alias:");
    stopped(repo.git("push", "-q", "alias:", "topic"), "memo.md");
    repo.ok("config", "--remove-section", `url.${fake}`);
    repo.ok("config", "--remove-section", `url.${other}`);
  });
  test("手元が古いときは、次の手を示す", () => {
    repo.sneak("tools/guard/test/extra.ts", "export {};\n");
    repo.sneak("src/a.ts", "export const a = 1;\n");
    const clone = join(repo.root, "clone");
    run(repo.root, "git", ["clone", "-q", repo.remote, clone]);
    run(clone, "git", ["-c", "user.name=a", "-c", "user.email=a@example.invalid", "commit", "-q", "--allow-empty", "-m", "先へ"]);
    run(clone, "git", ["push", "-q", "origin", "HEAD:ahead"]);
    stopped(push("topic"), "混ざっている.*git fetch");
    run(clone, "git", ["push", "-q", "origin", ":ahead"]);
  });
  test("履歴のない別のリモート", () => {
    repo.sneak("memo.md", "dummy\n");
    const other = join(repo.root, "other.git");
    run(repo.root, "git", ["init", "-q", "--bare", other]);
    stopped(repo.git("push", "-q", other, "topic"), "memo.md");
  });
});

describe("通す push", () => {
  test("新しい branch、続きの push、force push、削除", () => {
    repo.sneak("a.ts", "export {};\n");
    passed(push("topic:good"));
    repo.sneak("a.ts", "export const a = 1;\n");
    passed(push("topic:good"));
    repo.ok("commit", "-q", "--amend", "-m", "書き直す");
    passed(push("--force", "topic:good"));
    passed(push("--delete", "good"));
  });
  test("タグ", () => {
    repo.ok("tag", "-f", "-a", "-m", "最初の版", "v1");
    passed(push("v1"));
  });
  test("main の変更を取り込んだ branch", () => {
    repo.sneak("src/a.ts", "export {};\n");
    repo.ok("checkout", "-q", "main");
    repo.sneak("tools/guard/test/extra.ts", "export const extra = 1;\n");
    passed(push("main"));
    repo.ok("checkout", "-q", "topic");
    repo.ok("merge", "-q", "--no-edit", "main");
    passed(push("topic:merged"));
  });
  test("何もない送り先への、最初の push", () => {
    const empty = join(repo.root, "empty.git");
    run(repo.root, "git", ["init", "-q", "--bare", empty]);
    passed(repo.git("push", "-q", empty, "main"));
  });
});

describe("CI", () => {
  const ci = () => run(repo.dir, "node", ["tools/guard/main.ts", "ci", "main", "HEAD"]);
  test("文書を見つけ、文章の照合をしていないと書く", () => {
    writeFileSync(join(repo.dir, "a.ts"), "export {};\n");
    repo.ok("add", "a.ts");
    repo.ok("commit", "-qm", "変更");
    const good = ci();
    passed(good);
    if (!good.text.includes("照合: していません")) throw new Error(good.text);
    repo.sneak("memo.md", "dummy\n");
    stopped(ci(), "memo.md");
  });
});
