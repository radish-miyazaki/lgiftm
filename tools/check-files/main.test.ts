import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "check-files-"));
after(() => rmSync(root, { recursive: true, force: true }));
const repo = join(root, "work");
const tool = join(root, "tool");

function run(command: string, args: string[]) {
  const r = spawnSync(command, args, { cwd: repo, encoding: "utf8" });
  return { code: r.status, text: `${r.stdout}${r.stderr}` };
}
function git(...args: string[]): string {
  const r = run("git", args);
  assert.equal(r.code, 0, r.text);
  return r.text.trim();
}
function write(path: string, data: string | Buffer): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), data);
}
function commit(files: Record<string, string | Buffer> = {}): void {
  for (const [path, data] of Object.entries(files)) write(path, data);
  git("add", "-Af");
  git("commit", "-q", "--allow-empty", "-m", "変更");
}
const check = (base = "main", tip = "HEAD") => run("node", [join(tool, "main.ts"), base, tip]);
function denied(why: string): void {
  const r = check();
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, new RegExp(why));
}
function passed(): void {
  const r = check();
  assert.equal(r.code, 0, r.text);
}

mkdirSync(repo);
git("init", "-q", "-b", "main");
for (const [key, value] of [["user.name", "tester"], ["user.email", "tester@example.invalid"], ["commit.gpgsign", "false"]]) git("config", key!, value!);
commit({ "README.md": "# sample\n" });
cpSync(join(import.meta.dirname, "main.ts"), join(tool, "main.ts"));
writeFileSync(
  join(tool, "allowlist.json"),
  JSON.stringify({ pinned: { "README.md": git("rev-parse", "HEAD:README.md") }, extensions: ["ts", "css"], files: ["package.json", ".github/workflows/*.yml"] }),
);

beforeEach(() => {
  git("checkout", "-qfB", "topic", "main");
  git("clean", "-qfdx");
});

describe("拒否するファイル", () => {
  const files: Record<string, string | Buffer> = {
    "memo.md": "dummy\n",
    "MEMO.MD": "dummy\n",
    "memo.txt": "dummy\n",
    "memo.md.ts": "dummy\n",
    "docs/a.ts": "export {};\n",
    "src/Design/a.ts": "export {};\n",
    MEMO: "dummy\n",
    "memo.unknown": "dummy\n",
    ".claude/a.ts": "export {};\n",
    "src/README.md": "dummy\n",
    "page.html": "<p>dummy</p>\n",
    "shot.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]),
    "paper.pdf": "%PDF-1.7\n",
    "pack.zip": Buffer.from([0x50, 0x4b, 3, 4]),
    "data.json": "{}\n",
    ".env": "A=1\n",
    ".github/workflows/sub/a.yml": "a: 1\n",
  };
  for (const [path, data] of Object.entries(files)) {
    test(path, () => {
      commit({ [path]: data });
      denied("許可リストにない");
    });
  }
  for (const path of ["server/build/a.ts", "server/Build/dev/a.ts", "server/build/package.json", "node_modules/a/a.ts", ".cloudflare/a.ts"]) {
    test(path, () => {
      commit({ [path]: "{}\n" });
      denied("ツールが作るフォルダには置けない");
    });
  }
  test("使えない文字の入ったパス", () => {
    commit({ "説明.ts": "export {};\n" });
    denied("使えない文字");
  });
  test("固定したファイルの変更と削除", () => {
    commit({ "README.md": "# changed\n" });
    denied("変更しないと決めた");
    git("checkout", "-qfB", "topic", "main");
    git("rm", "-q", "README.md");
    commit();
    denied("変更しないと決めた");
  });
  test("固定したファイルの実行権限", () => {
    git("update-index", "--chmod=+x", "README.md");
    git("commit", "-qm", "変更");
    denied("変更しないと決めた");
  });
  test("このチェックのファイルの削除", () => {
    commit({ "tools/check-files/main.ts": "export {};\n" });
    git("rm", "-q", "tools/check-files/main.ts");
    commit();
    denied("削除できない");
  });
  test("symlink", () => {
    symlinkSync("README.md", join(repo, "link.ts"));
    commit();
    denied("通常のファイルではない");
  });
  test("submodule", () => {
    git("update-index", "--add", "--cacheinfo", `160000,${git("rev-parse", "HEAD")},sub.ts`);
    git("commit", "-qm", "変更");
    denied("通常のファイルではない");
  });
});

describe("拒否する内容", () => {
  const long = "A".repeat(400);
  const contents: Record<string, string | Buffer> = {
    バイナリ: Buffer.from([1, 0, 2]),
    "UTF-8 ではないテキスト": Buffer.from([0xff, 0xfe, 0x41]),
    画像: `const a = "data:image/png;base64,${long}";\n`,
    フォント: `const a = "url(data:font/woff2;base64,${long})";\n`,
    "大きな SVG": `const a = '<svg viewBox="0 0 1 1"><path d="${long}"/></svg>';\n`,
    図: `const a = {"type": "${"excali"}draw/clipboard"};\n`,
  };
  for (const [name, data] of Object.entries(contents)) {
    test(name, () => {
      commit({ "a.ts": data });
      denied("UTF-8 のテキストではない|埋め込まれている");
    });
  }
});

describe("範囲内の commit を 1 つずつチェックする", () => {
  test("追加してから削除した文書", () => {
    commit({ "memo.md": "dummy\n" });
    git("rm", "-q", "memo.md");
    commit();
    denied("memo.md");
  });
  test("名前を変えて削除した文書", () => {
    commit({ "a.ts": "export {};\n" });
    git("mv", "a.ts", "a.md");
    commit();
    git("mv", "a.md", "a.ts");
    commit();
    denied("a.md");
  });
  test("merge した側の branch と、merge commit だけにある文書", () => {
    git("checkout", "-qB", "side");
    commit({ "side.md": "dummy\n" });
    git("rm", "-q", "side.md");
    commit();
    git("checkout", "-q", "topic");
    commit({ "a.ts": "export {};\n" });
    git("merge", "-q", "--no-commit", "--no-ff", "side");
    commit({ "merged.md": "dummy\n" });
    denied("side.md[^]*merged.md");
  });
  test("範囲外の文書はチェックしない", () => {
    commit({ "old.md": "dummy\n" });
    git("tag", "-f", "base");
    commit({ "a.ts": "export {};\n" });
    const r = check("base");
    assert.equal(r.code, 0, r.text);
  });
  test("出力は短く、見つけた内容を出さない", () => {
    commit(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${i}/${"x".repeat(200)}/${"y".repeat(100)}.md`, "ひみつの文章\n"])));
    const r = check();
    assert.equal(r.code, 1);
    assert.ok(r.text.includes("30 件") && r.text.length < 6000 && !r.text.includes("ひみつ"), r.text);
  });
});

describe("許可するファイル", () => {
  test("ソースコードと、名前で許可したファイル", () => {
    commit({ "src/a.ts": "// 動きを計算する\nexport {};\n", "src/build.ts": "export {};\n", "rebuild/a.ts": "export {};\n", "build-tools/a.ts": "export {};\n", "client/package.json": "{}\n", ".github/workflows/a.yml": "a: 1\n", "empty.css": "" });
    passed();
  });
  test("短い埋め込み", () => {
    commit({ "a.ts": `const a = ["data:image/gif;base64,R0lGODlhAQABAAAAACw=", '<svg onload="x()"></svg>'];\n` });
    passed();
  });
  test("変更のない範囲と、文書かツールが作るフォルダのファイルを削除するだけの commit", () => {
    passed();
    commit({ "old.md": "dummy\n", "server/build/a.ts": "export {};\n" });
    git("tag", "-f", "base");
    git("rm", "-q", "old.md", "server/build/a.ts");
    commit();
    assert.equal(check("base").code, 0);
  });
});

test("チェックできないときは失敗する", () => {
  for (const args of [["main"], ["main", "nothing"], ["--all", "HEAD"]]) assert.notEqual(run("node", [join(tool, "main.ts"), ...args]).code, 0);
});
