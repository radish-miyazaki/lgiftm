// 秘密情報と、大きすぎるファイルを見つける。見つけた値は表示しない。
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

const MAX_BYTES = 500_000;

const SECRET_FILES =
  /^(?:\.env|\.dev\.vars)(?!.*\.example$)|\.(?:pem|key|p12|pfx|jks|keystore)$|^id_(?:rsa|dsa|ecdsa|ed25519)$/i;
const SECRETS: [string, RegExp][] = [
  ["秘密鍵", /-----BEGIN [A-Z ]*PRIVATE KEY/],
  ["GitHub の token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{40,})/],
  ["AWS のアクセスキー", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["Google の API キー", /\bAIza[\w-]{35}/],
  ["npm の token", /\bnpm_[A-Za-z0-9]{36}/],
  ["Slack の token", /\bxox[abeoprs]-[\w-]{10,}/],
  ["API キー", /\bsk[-_][\w-]{20,}/],
  ["Discord の Webhook", /discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]{20,}/],
  ["JWT", /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/],
  ["パスワード入りの URL", /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@"'`$<{]+:[^\s/@"'`$<{]{6,}@/i],
];
// 名前から秘密情報とわかるものに入れた、数字と英字の混ざった長い値
const ASSIGNED =
  /(?:secret|token|passw(?:or)?d|api_?key|private_?key|credential)\w*["'`]?\s*[:=]\s*["'`]?(?=[\w+/=.-]*\d)(?=[\w+/=.-]*[A-Za-z])[\w+/=-]{24,}/i;

export function findSecret(text: string): { line: number; kind: string } | undefined {
  for (const [kind, pattern] of [...SECRETS, ["秘密情報らしい値", ASSIGNED] satisfies [string, RegExp]]) {
    const at = text.search(pattern);
    if (at >= 0) return { line: text.slice(0, at).split("\n").length, kind };
  }
  return undefined;
}

export function checkFile(path: string, size: number, read: () => Buffer): string[] {
  if (SECRET_FILES.test(basename(path))) return [`${path}: 秘密情報を入れるファイルは置かない`];
  if (size > MAX_BYTES) return [`${path}: ファイルサイズが大きすぎる（${size} バイト。上限は ${MAX_BYTES}）`];
  const secret = findSecret(read().toString("latin1"));
  return secret ? [`${path}:${secret.line}: ${secret.kind}が入っている`] : [];
}

function git(root: string, args: string[], input = ""): Buffer {
  const env = { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" };
  const { status, stdout, stderr, error } = spawnSync("git", args, { cwd: root, input, maxBuffer: 1 << 30, env });
  if (error || status !== 0) throw new Error(`git ${args[0]} が失敗した（${error?.message ?? stderr.toString()}）`);
  return stdout;
}

// いまのフォルダにあるファイル。Git が無視するものは除く
export function workingFiles(root: string): string[] {
  const listed = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).toString("utf8");
  const paths = [...new Set(listed.split("\0").filter(Boolean))];
  return paths.filter((path) => lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile());
}

export function checkWorkingFiles(root: string, paths: string[]): string[] {
  return paths.flatMap((path) => {
    const full = join(root, path);
    return checkFile(path, lstatSync(full).size, () => readFileSync(full));
  });
}

// tip から到達でき、known から到達できない commit で追加した内容とメッセージ。後の commit で削除したものもチェックする
export function checkCommits(root: string, tip: string, known: string[]): string[] {
  const range = ["--end-of-options", tip, ...known.map((commit) => `^${commit}`)];
  const commits = git(root, ["rev-list", ...range])
    .toString("utf8")
    .split("\n")
    .filter(Boolean);
  const problems = commits.flatMap((commit) => {
    const secret = findSecret(git(root, ["cat-file", "commit", commit]).toString("latin1"));
    return secret ? [`${commit.slice(0, 9)} のメッセージ: ${secret.kind}が入っている`] : [];
  });
  const objects = git(root, ["-c", "core.quotePath=false", "rev-list", "--objects", "--no-object-names", ...range]);
  const types = git(
    root,
    ["cat-file", "--batch-check=%(objecttype) %(objectname) %(objectsize)"],
    objects.toString("utf8"),
  );
  const names = pathsOf(root, commits);
  for (const line of types.toString("utf8").split("\n").filter(Boolean)) {
    const [type, id, size] = line.split(" ");
    if (type !== "blob") continue;
    const path = names.get(id!) ?? id!;
    problems.push(...checkFile(path, Number(size), () => git(root, ["cat-file", "blob", id!])));
  }
  console.log(`${commits.length} 個の commit の内容をチェックしました`);
  return problems;
}

function pathsOf(root: string, commits: string[]): Map<string, string> {
  const args = ["diff-tree", "--stdin", "-r", "-m", "--root", "--raw", "-z", "--no-renames", "--no-abbrev"];
  const parts = git(root, args, `${commits.join("\n")}\n`)
    .toString("utf8")
    .split("\0");
  const names = new Map<string, string>();
  for (let i = 0; i < parts.length - 1; i++) {
    const blob = /^:\d{6} \d{6} [0-9a-f]+ ([0-9a-f]+) /.exec(parts[i]!)?.[1];
    if (blob) names.set(blob, parts[++i]!);
  }
  return names;
}
