// Git hook の入口と、手元の設定を置く。
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, join, resolve } from "node:path";
import type { Git } from "./git.ts";
import { ALLOWLIST_PATH } from "./paths.ts";
import { loadPhrases } from "./phrases.ts";
import { codeHash, hashOf } from "./rules.ts";
import { Stop } from "./stop.ts";

export const HOOKS = ["pre-commit", "pre-merge-commit", "commit-msg", "pre-applypatch", "applypatch-msg", "pre-push"];

const read = (name: string) => readFileSync(join(import.meta.dirname, name));

export function isInstalled(commonDir: string, entries: Set<string>): boolean {
  return HOOKS.every((hook) => {
    const path = join(commonDir, "hooks", hook);
    if (!existsSync(path)) return false;
    const stat = lstatSync(path);
    return stat.isFile() && (stat.mode & 0o100) !== 0 && entries.has(hashOf(readFileSync(path)));
  });
}

// 照合に使えない資料のファイルの名前を返す。
export function install(git: Git, phrasesDir: string): string[] {
  const path = resolve(phrasesDir);
  if (!existsSync(path)) throw new Stop(`手元の資料のフォルダがありません（${phrasesDir}）`);
  const dir = realpathSync(path);
  const skipped: string[] = [];
  loadPhrases(dir, skipped);
  if (git.try(["config", "--get", "core.hooksPath"]).status === 0) throw new Stop("core.hooksPath が設定されています。消してからやり直してください");
  const common = git.commonDir();
  const entry = read("entry.sh");
  mkdirSync(join(common, "hooks"), { recursive: true });
  const paths = HOOKS.map((hook) => join(common, "hooks", hook));
  const other = paths.find((p) => existsSync(p) && !readFileSync(p).toString("utf8").includes("tools/guard/main.ts"));
  if (other) throw new Stop(`別の Git hook があります（${basename(other)}）`);
  for (const path of paths) {
    writeFileSync(path, entry);
    chmodSync(path, 0o755);
  }
  const config = join(common, "config");
  const set = (key: string, value: string) => git.run(["config", "--file", config, "--replace-all", key, value]);
  set("guard.phrases", dir);
  set("guard.forbid", homedir());
  git.run(["config", "--file", config, "--add", "guard.forbid", userInfo().username]);
  set("guard.entry", hashOf(entry));
  return skipped;
}

export const readAllowlist = (): string => read(basename(ALLOWLIST_PATH)).toString("utf8");

// いまの検査のスクリプトと許可リストを、承認したものとして覚える。
export function approve(git: Git): void {
  const config = join(git.commonDir(), "config");
  for (const [key, hash] of [["guard.allowlist", hashOf(readAllowlist())], ["guard.code", codeHash()]] as const) {
    const have = git.try(["config", "--file", config, "--get-all", key]).out.toString("utf8").split("\n");
    if (!have.includes(hash)) git.run(["config", "--file", config, "--add", key, hash]);
  }
}
