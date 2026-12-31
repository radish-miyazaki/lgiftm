// このリポジトリに置いてよいファイルだけかを、範囲内の commit ごとにチェックする。
// 途中で追加して後で削除したファイルも見つける。置いてよいものは allowlist.json に書く。
//
//   node tools/check-files/main.ts <base> <head>
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Allowlist = {
  // 内容まで固定するファイル。パスから blob の ID を引く
  pinned: Record<string, string>;
  // 拡張子。先頭のドットは付けない
  extensions: string[];
  // 拡張子では決められないファイル。「/」があればパス、なければ名前で比べる。「*」は 1 階層の中だけに一致する
  files: string[];
};
type Change = { path: string; mode: string; blob: string; deleted: boolean };

const setOf = (words: string) => new Set(words.split(" "));
const DOCUMENT_EXTENSIONS = setOf(
  "md mdx mdown mkd markdown rmd qmd txt text rst adoc asciidoc org tex typ rtf rtfd csv tsv log " +
    "pdf ps epub doc docx docm dot dotx odt ods odp xls xlsx xlsm ppt pptx key pages numbers " +
    "html htm xhtml mhtml eml msg ipynb drawio excalidraw fig sketch " +
    "png jpg jpeg gif webp avif bmp tif tiff heic heif ico svg psd ai " +
    "zip tar gz tgz bz2 xz zst 7z rar jar br lz4 dmg iso patch diff bak orig",
);
const DOCUMENT_FOLDERS = setOf("doc docs document documents documentation adr adrs design designs draft drafts memo memos notes rfc rfcs spec specs wiki");
// ツールが作るフォルダ。.gitignore にあるものと同じ
const GENERATED_FOLDERS = setOf("build node_modules .cloudflare");
const MAX_SHOWN = 20;

const allow = JSON.parse(readFileSync(join(import.meta.dirname, "allowlist.json"), "utf8")) as Allowlist;

function git(args: string[], input = ""): Buffer {
  const { status, stdout, error } = spawnSync("git", args, { input, maxBuffer: 1 << 29, stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" } });
  if (error || status !== 0) throw new Error(`git ${args[0]} が失敗した（${error?.message ?? status}）`);
  return stdout;
}

function isListed(path: string): boolean {
  return allow.files.some((entry) => {
    const pattern = entry.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*");
    return new RegExp(`^${pattern}$`).test(entry.includes("/") ? path : path.split("/").at(-1)!);
  });
}

// 拒否する理由を返す。置いてよければ undefined
function checkPath({ path, mode, blob, deleted }: Change): string | undefined {
  if (Object.hasOwn(allow.pinned, path)) return !deleted && mode === "100644" && blob === allow.pinned[path] ? undefined : "変更しないと決めたファイルが変わっている";
  if (deleted) return path.startsWith("tools/check-files/") ? "このチェックのファイルは削除できない" : undefined;
  if (mode !== "100644" && mode !== "100755") return "通常のファイルではない（symlink か submodule）";
  if (!/^[A-Za-z0-9._@+/-]+$/.test(path)) return "パスに使えない文字がある";
  const folders = path.toLowerCase().split("/");
  const [, ...extensions] = folders.pop()!.split(".");
  if (folders.some((f) => DOCUMENT_FOLDERS.has(f))) return "文書のフォルダは許可リストにない";
  if (folders.some((f) => GENERATED_FOLDERS.has(f))) return "ツールが作るフォルダには置けない";
  if (isListed(path)) return undefined;
  if (extensions.length === 0 || extensions.some((e) => DOCUMENT_EXTENSIONS.has(e))) return "文書か画像かアーカイブの形式で、許可リストにない";
  return folders[0] !== ".claude" && allow.extensions.includes(extensions.at(-1)!) ? undefined : "許可リストにない形式";
}

// 名前だけをソースコードにした、画像やアーカイブなどを見つける。短い埋め込みは許可する
function checkContent(data: Buffer): string | undefined {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return "UTF-8 のテキストではない";
  }
  if (text.includes("\0")) return "UTF-8 のテキストではない";
  const isEmbedded =
    /data:(?:image|application|font|audio|video)\/[\w.+-]+[^,"'\s]{0,60},[\w%+/=.-]{200}/i.test(text) ||
    /"type"\s*:\s*"excalidraw|<mx(?:file|graphmodel)\b/i.test(text) ||
    text.split(/<svg/i).slice(1).some((s) => s.search(/<\/svg/i) >= 400);
  return isEmbedded ? "画像か図かフォントが、テキストとして埋め込まれている" : undefined;
}

// commit ごとの変更。merge では、すべての親との差分をチェックする
function changesOf(commits: string[]): Map<string, Change[]> {
  const parts = git(["diff-tree", "--stdin", "-r", "-m", "--root", "--raw", "-z", "--no-renames", "--no-abbrev", "--ignore-submodules=none"], `${commits.join("\n")}\n`).toString("utf8").split("\0");
  const found = new Map<string, Change[]>(commits.map((c) => [c, []]));
  let current: Change[] | undefined;
  for (let i = 0; i < parts.length - 1; i++) {
    const commit = /^[0-9a-f]{40,64}\b/.exec(parts[i]!)?.[0];
    if (commit) {
      current = found.get(commit);
      continue;
    }
    const m = /^:\d{6} (\d{6}) [0-9a-f]+ ([0-9a-f]+) ([A-Z])/.exec(parts[i]!);
    const path = parts[++i];
    if (!m || !path || !current) throw new Error("変更の一覧を読めない");
    current.push({ path, mode: m[1]!, blob: m[2]!, deleted: m[3] === "D" });
  }
  return found;
}

function check(base: string, tip: string): string[] {
  const commits = git(["rev-list", "--reverse", "--end-of-options", tip, `^${base}`]).toString("utf8").split("\n").filter(Boolean);
  if (commits.length === 0) return [];
  const problems = new Set<string>();
  const contents = new Map<string, string | undefined>();
  for (const [commit, changes] of changesOf(commits)) {
    for (const change of changes) {
      let why = checkPath(change);
      if (!why && !change.deleted && !Object.hasOwn(allow.pinned, change.path)) {
        if (!contents.has(change.blob)) contents.set(change.blob, checkContent(git(["cat-file", "blob", change.blob])));
        why = contents.get(change.blob);
      }
      if (why) problems.add(`${commit.slice(0, 9)} ${JSON.stringify(change.path.slice(0, 200))}: ${why}`);
    }
  }
  console.log(`${commits.length} 個の commit をチェックしました`);
  return [...problems];
}

const [base, tip] = process.argv.slice(2);
if (!base || !tip) throw new Error("base と head を指定する");
const problems = check(base, tip);
if (problems.length > 0) {
  console.error(`置けないファイルがあります（${problems.length} 件）`);
  for (const p of problems.slice(0, MAX_SHOWN)) console.error(`  ${p}`);
  process.exitCode = 1;
}
