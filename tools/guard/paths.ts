// パスとファイルの種類の規則。知らない形は、すべて断る。

export type Allowlist = {
  // 中身まで固定するファイル。パスから blob の ID を引く
  pinned: Record<string, string>;
  // 拡張子。先頭の点は付けない
  extensions: string[];
  // 拡張子では決められないファイル。「/」があればパス、なければ名前で比べる。「*」は 1 階層の中だけに合う
  files: string[];
};

const DOCUMENT_EXTENSIONS = new Set(
  (
    "md mdx mdown mkd markdown rmd qmd txt text rst adoc asciidoc org tex typ rtf rtfd csv tsv log " +
    "pdf ps epub doc docx docm dot dotx odt ods odp xls xlsx xlsm ppt pptx key pages numbers " +
    "html htm xhtml mhtml eml msg ipynb drawio excalidraw fig sketch " +
    "png jpg jpeg gif webp avif bmp tif tiff heic heif ico svg psd ai " +
    "zip tar gz tgz bz2 xz zst 7z rar jar br lz4 dmg iso patch diff bak orig"
  ).split(" "),
);
const DOCUMENT_DIRECTORIES = new Set(
  "doc docs document documents documentation adr adrs design designs draft drafts memo memos notes rfc rfcs spec specs wiki".split(" "),
);
const REGULAR_MODES = new Set(["100644", "100755"]);

export const ALLOWLIST_PATH = "tools/guard/allowlist.json";

// 検査の仕組みそのもの。ほかの変更と混ぜない。
const GUARD_PATHS = [/^tools\/guard\//, /^\.claude\//, /^\.github\//, /^\.gitignore$/];

const segments = (path: string) => path.normalize("NFKC").toLowerCase().split("/");

export function isDocumentPath(path: string): boolean {
  const name = segments(path).at(-1)!;
  const parts = name.split(".");
  return parts.length === 1 || parts.slice(1).some((p) => DOCUMENT_EXTENSIONS.has(p));
}

export const isGuardPath = (path: string): boolean => GUARD_PATHS.some((p) => p.test(path));

export function parseAllowlist(text: string): Allowlist {
  const value = JSON.parse(text) as Allowlist;
  const strings = (v: unknown) => Array.isArray(v) && v.every((s) => typeof s === "string");
  const pinnedOk = value.pinned && typeof value.pinned === "object" && Object.values(value.pinned).every((v) => /^[0-9a-f]{40,64}$/.test(v));
  if (!pinnedOk || !strings(value.extensions) || !strings(value.files)) throw new Error("許可リストの形が正しくない");
  return value;
}

function isListed(path: string, files: string[]): boolean {
  return files.some((entry) => {
    const pattern = entry.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*");
    return new RegExp(`^${pattern}$`).test(entry.includes("/") ? path : path.split("/").at(-1)!);
  });
}

// 断る理由を返す。通してよければ undefined。
export function checkPath(path: string, mode: string, blob: string, allow: Allowlist): string | undefined {
  if (Object.hasOwn(allow.pinned, path)) {
    if (!REGULAR_MODES.has(mode)) return "通常のファイルではない";
    return allow.pinned[path] === blob ? undefined : "変更しないと決めたファイルが変わっている";
  }
  if (mode === "120000") return "symlink は置けない";
  if (mode === "160000") return "submodule は置けない";
  if (!REGULAR_MODES.has(mode)) return "通常のファイルではない";
  if (!/^[A-Za-z0-9._@+/-]+$/.test(path)) return "パスに使えない文字がある";

  const parts = segments(path);
  if (parts.slice(0, -1).some((p) => DOCUMENT_DIRECTORIES.has(p))) return "文書のフォルダは許可リストにない";
  if (isListed(path, allow.files)) return undefined;
  if (isDocumentPath(path)) return "文書か画像か書庫の形式で、許可リストにない";
  if (parts[0] === ".claude") return "Claude Code 向けのファイルで、許可リストにない";
  if (!allow.extensions.includes(parts.at(-1)!.split(".").at(-1)!)) return "許可リストにない形式";
  return undefined;
}
