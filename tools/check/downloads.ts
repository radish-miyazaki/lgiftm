// ダウンロードした Gleam の依存が、manifest.toml にあるものと同じかをチェックする。
// gleam は、ダウンロードしたファイルを「<SHA-256>.tar」の名前で、1 つのフォルダに保存する。
// 保存先が空の状態から依存を入れる CI で使う。手元の保存先にはほかのプロジェクトの依存も入っているので、手元では失敗する。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readManifest } from "./dependencies.ts";

// count は、manifest.toml にある依存の数。同じものは 1 つと数える
type Result = { count: number; problems: string[] };
type Download = { file: string; sha256: string };

const fileOf = (checksum: string) => `${checksum}.tar`;

function readDownloads(folder: string): Download[] | string {
  let path = folder;
  try {
    return readdirSync(folder).map((file) => {
      path = join(folder, file);
      return { file, sha256: createHash("sha256").update(readFileSync(path)).digest("hex").toUpperCase() };
    });
  } catch {
    return `gleam の保存先を読めない（${path}）`;
  }
}

// packages は、manifest.toml があるフォルダの名前
export function checkDownloads(root: string, packages: string[], folder: string): Result {
  const expected = new Map<string, string>();
  const problems: string[] = [];
  for (const where of packages) {
    // gleam は、作業フォルダの manifest.toml を書き直すことがあるので、commit から読む
    const text = execFileSync("git", ["show", `HEAD:${where}/manifest.toml`], { cwd: root, encoding: "utf8" });
    const manifest = readManifest(text);
    problems.push(...manifest.unread.map((line) => `${where}/manifest.toml: 読み取れない行がある（${line}）`));
    for (const [name, { source, checksum }] of manifest.packages) {
      if (source === "local") continue;
      if (checksum) expected.set(fileOf(checksum), name);
      else problems.push(`${where}/manifest.toml: ${name} の SHA-256 がない`);
    }
  }
  const count = expected.size;
  const downloads = readDownloads(folder);
  if (typeof downloads === "string") return { count, problems: [...problems, downloads] };

  const files = new Set(downloads.map(({ file }) => file));
  const differences = [
    ...[...expected]
      .filter(([file]) => !files.has(file))
      .map(([file, name]) => `${name}: manifest.toml にある ${file} をダウンロードしていない`),
    ...downloads.flatMap(({ file, sha256 }) => {
      if (!expected.has(file)) return [`${file}: manifest.toml にないものをダウンロードした`];
      return fileOf(sha256) === file ? [] : [`${file}: 中身の SHA-256 が名前と違う（${sha256}）`];
    }),
  ];
  if (differences.length > 0) {
    differences.push("manifest.toml を手で書き換えて合わせずに、配布元にあるファイルの SHA-256 を確かめる");
  }
  return { count, problems: [...problems, ...differences] };
}
