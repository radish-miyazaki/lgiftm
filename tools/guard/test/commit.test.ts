import { chmodSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { passed, Repo, run, STORY, stopped } from "./helper.ts";

const repo = new Repo();
beforeEach(() => repo.reset());

const commit = (path: string, data: string | Buffer, message = "変更") => {
  repo.write(path, data);
  repo.ok("add", "-f", path);
  return repo.git("commit", "-qm", message);
};

describe("commit で断るファイル", () => {
  const denied: [string, string | Buffer][] = [
    ["memo.md", "dummy\n"],
    ["MEMO.MD", "dummy\n"],
    ["src/memo.mdx", "dummy\n"],
    ["memo.txt", "dummy\n"],
    ["memo.md.ts", "dummy\n"],
    ["docs/a.ts", "export {};\n"],
    ["Docs/a.ts", "export {};\n"],
    ["src/adr/a.ts", "export {};\n"],
    ["MEMO", "dummy\n"],
    ["memo.unknown", "dummy\n"],
    ["CLAUDE.md", "dummy\n"],
    [".claude/agents/a.md", "dummy\n"],
    [".claude/agents/a.json", "{}\n"],
    ["shot.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1])],
    ["pack.zip", Buffer.from([0x50, 0x4b, 3, 4])],
    ["paper.pdf", "%PDF-1.7\n"],
    ["page.html", "<p>dummy</p>\n"],
    ["src/README.md", "dummy\n"],
    ["説明.ts", "export {};\n"],
    [".env", "A=1\n"],
    ["design/a.ts", "export {};\n"],
    ["src/memos/a.ts", "export {};\n"],
    ["data.json", "{}\n"],
    [".github/workflows/sub/a.yml", "a: 1\n"],
  ];
  for (const [path, data] of denied) test(path, () => stopped(commit(path, data), "許可リストにない|使えない文字"));

  test("拡張子を変えたバイナリ", () => stopped(commit("a.ts", Buffer.from([1, 0, 2])), "UTF-8 の文章ではない"));
  test("README.md の変更", () => stopped(commit("README.md", "# changed\n"), "変更しないと決めた"));
  test("README.md の削除", () => {
    repo.ok("rm", "-q", "README.md");
    stopped(repo.git("commit", "-qm", "変更"), "変更しないと決めた");
  });
  test("symlink", () => {
    symlinkSync("README.md", join(repo.dir, "link.ts"));
    repo.ok("add", "link.ts");
    stopped(repo.git("commit", "-qm", "変更"), "symlink");
  });
  test("submodule", () => {
    repo.ok("update-index", "--add", "--cacheinfo", `160000,${repo.ok("rev-parse", "HEAD")},sub`);
    stopped(repo.git("commit", "-qm", "変更"), "submodule");
  });
  test("名前を変えた文書", () => {
    repo.sneak("memo.md", "dummy\n");
    repo.ok("mv", "memo.md", "notes2.md");
    stopped(repo.git("commit", "-qm", "変更"), "許可リストにない");
  });
  test("staged だけにあり、作業フォルダでは消した文書", () => {
    repo.write("memo.md", "dummy\n");
    repo.ok("add", "memo.md");
    repo.ok("rm", "-q", "--cached", "--ignore-unmatch", "none");
    repo.write("memo.md", "");
    stopped(repo.git("commit", "-qm", "変更"), "memo.md");
  });
  test("commit -a と、パスを指定した commit", () => {
    commit("a.ts", "export {};\n");
    repo.write("a.ts", `// ${STORY}\n`);
    stopped(repo.git("commit", "-qam", "変更"), "同じ文章");
    stopped(repo.git("commit", "-qm", "変更", "a.ts"), "同じ文章");
  });
  test("設定を -c で差し替えても効かない", () => {
    repo.write("a.ts", `// ${STORY}\n`);
    repo.ok("add", "a.ts");
    stopped(repo.git("-c", `guard.phrases=${repo.root}`, "commit", "-qm", "変更"), "同じ文章");
  });
});

describe("commit で断る中身とメッセージ", () => {
  test("手元のパスが入ったファイル", () => stopped(commit("a.ts", `const p = "${["", "Users", "someone", "x"].join("/")}";\n`), "手元のパス"));
  test("手元のパスが入ったメッセージ", () => stopped(commit("a.ts", "export {};\n", ["", "home", "someone", "x"].join("/")), "手元のパス"));
  test("資料のフォルダの名前", () => stopped(commit("a.ts", "// papers-for-test\n"), "手元の名前"));
  test("資料のファイルの名前", () => stopped(commit("a.ts", "// TALE.md を見る\n"), "資料の名前"));
  test("資料の番号", () => stopped(commit("a.ts", "export {};\n", `${"AD"}R 0042 のとおり`), "資料の番号"));
  test("資料の文章のメッセージ", () => stopped(commit("a.ts", "export {};\n", STORY), "同じ文章"));
  test("Claude の記述", () => stopped(commit("a.ts", "export {};\n", "変更\n\nCo-Authored-By: Claude <a@example.invalid>"), "Claude の記述"));
});

describe("commit で断る、文字にした画像と図", () => {
  const long = "A".repeat(400);
  const denied: Record<string, string> = {
    画像: `const a = "data:image/png;base64,${long}";\n`,
    書体: `@font-face { src: url(data:font/woff2;base64,${long}); }\n`,
    "大きな SVG": `const a = '<svg viewBox="0 0 1 1"><path d="${long}"/></svg>';\n`,
    図: `const a = {"type": "${"excali"}draw/clipboard"};\n`,
  };
  for (const [name, data] of Object.entries(denied)) test(name, () => stopped(commit("a.ts", data), "埋め込まれている"));
  test("短いものは通す", () => passed(commit("a.ts", `const a = ["data:image/gif;base64,R0lGODlhAQABAAAAACw=", '<svg onload="x()"></svg>'];\n`)));
});

describe("エディタで書くメッセージ", () => {
  const edit = (line: string, ...args: string[]) => {
    repo.write("a.ts", `const p = "${["", "Users", "someone", "x"].join("/")}";\n`);
    repo.ok("add", "a.ts");
    repo.ok("commit", "-q", "--no-verify", "-m", "変更");
    repo.write("a.ts", "export {};\n");
    repo.write("TALE.md", "dummy\n");
    repo.ok("add", "a.ts");
    const editor = join(repo.root, "editor.sh");
    writeFileSync(editor, `#!/bin/sh\n{ echo '${line}'; cat "$1"; } > "$1.new" && mv "$1.new" "$1"\n`);
    chmodSync(editor, 0o755);
    return run(repo.dir, "git", ["commit", "-q", ...args], { env: { GIT_EDITOR: editor } });
  };
  test("Git が捨てる部分では止まらない", () => passed(edit("動きを直す", "-v")));
  test("書いた文章は調べる", () => stopped(edit(STORY, "-v"), "同じ文章"));
  test("-m で書いた # の行も調べる", () => stopped(commit("a.ts", "export {};\n", `変更\n\n# ${STORY}`), "同じ文章"));
});

describe("許可リストの変更", () => {
  const changed = JSON.stringify({ pinned: {}, extensions: ["ts", "json", "md"], files: [] });
  test("承認していない許可リスト", () => stopped(commit("tools/guard/allowlist.json", changed), "承認されたものと違い"));
  test("ほかの変更と混ぜた、承認済みの許可リスト", () => {
    repo.write("tools/guard/allowlist.json", changed);
    passed(repo.approve());
    repo.ok("add", "tools/guard/allowlist.json");
    repo.write("tools/guard/test/extra.ts", "export {};\n");
    repo.ok("add", "tools/guard/test/extra.ts");
    stopped(repo.git("commit", "-qm", "変更"), "許可リストの変更に");
    repo.ok("rm", "-qf", "--cached", "tools/guard/test/extra.ts");
    passed(repo.git("commit", "-qm", "変更"));
  });
  test("許可リストの削除", () => {
    repo.ok("rm", "-q", "--cached", "tools/guard/allowlist.json");
    stopped(repo.git("commit", "-qm", "変更"), "許可リストは消せない");
  });
  test("検査の仕組みと、機能の変更を混ぜる", () => {
    repo.write("tools/guard/test/extra.ts", "export {};\n");
    repo.write("src/a.ts", "export {};\n");
    repo.ok("add", "-A");
    stopped(repo.git("commit", "-qm", "変更"), "混ざっている");
  });
});

describe("通す commit", () => {
  test("ソースコード", () => passed(commit("src/a.ts", "// 動きを計算する\nexport const a = 1;\n", "動きの計算を足す")));
  test("実行できるソースコード", () => {
    repo.write("src/a.ts", "export {};\n");
    chmodSync(join(repo.dir, "src/a.ts"), 0o755);
    repo.ok("add", "-A");
    passed(repo.git("commit", "-qm", "変更"));
  });
  test(".gitignore と検査の仕組み", () => {
    repo.write(".gitignore", "*.md\n");
    repo.write("tools/guard/test/extra.ts", "export {};\n");
    repo.ok("add", "-A");
    passed(repo.git("commit", "-qm", "変更"));
  });
  test("文書を消す", () => {
    repo.sneak("memo.md", "dummy\n");
    repo.ok("rm", "-q", "memo.md");
    passed(repo.git("commit", "-qm", "変更"));
  });
  test("名前で許可した設定ファイル", () => {
    for (const path of ["package.json", "client/package.json"]) passed(commit(path, "{}\n"));
    passed(commit(".github/workflows/check.yml", "a: 1\n"));
  });
  test("手元のパスに似た、普通のパス", () => {
    passed(commit("client/src/pages/home/view.ts", 'import "./pages/home/view.ts";\nimport "../components/Users/List.ts";\nfetch("https://example.invalid/home/feed");\nconst cache = "/home/runner/.cache";\n'));
  });
  test("package.json の種類の指定に左右されない", () => {
    passed(commit("package.json", '{ "type": "commonjs" }\n'));
    passed(commit("src/a.ts", "export {};\n"));
    stopped(commit("memo.md", "dummy\n"), "memo.md");
  });
  test("検査の仕組みと機能の両方が進んだ main の取り込み", () => {
    repo.ok("checkout", "-qB", "ahead");
    repo.sneak("tools/guard/test/extra.ts", "export {};\n");
    repo.sneak("src/a.ts", "export {};\n");
    repo.ok("checkout", "-qB", "topic", "main");
    passed(commit("src/b.ts", "export const b = 1;\n"));
    passed(repo.git("merge", "-q", "--no-edit", "ahead"));
  });
  test("メールアドレス", () => passed(commit("a.ts", '// someone@example.invalid\nexport {};\n', "連絡先 someone@example.invalid")));
  test("空の commit と amend", () => {
    passed(repo.git("commit", "-q", "--allow-empty", "-m", "空"));
    passed(repo.git("commit", "-q", "--allow-empty", "--amend", "-m", "空のまま"));
  });
  test("merge", () => {
    repo.ok("checkout", "-qb", "a");
    passed(commit("a.ts", "export {};\n"));
    repo.ok("checkout", "-qb", "b", "main");
    passed(commit("b.ts", "export const b = 1;\n"));
    passed(repo.git("merge", "-q", "--no-edit", "a"));
  });
});
