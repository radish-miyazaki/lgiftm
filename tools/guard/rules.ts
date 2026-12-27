// ファイルの中身と、commit メッセージなどの文章の規則。
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { Git } from "./git.ts";
import { type Allowlist, ALLOWLIST_PATH, parseAllowlist } from "./paths.ts";
import { distinctiveNames, loadPhrases, type PhraseIndex } from "./phrases.ts";
import { Stop } from "./stop.ts";

export type Problem = { where: string; why: string };

export type Settings = {
  // 手元の資料。CI では持たない
  phrases: PhraseIndex | undefined;
  forbidden: string[];
  names: string[];
  // 承認された許可リストのハッシュ。CI では確かめない
  approved: Set<string> | undefined;
  // 承認された Git hook の入口のハッシュ
  entries: Set<string>;
};

const UNAPPROVED = "承認されたものと違います。オーナーが、端末で node tools/guard/main.ts approve を実行してください";

export const hashOf = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

const blobId = (data: Buffer | string): string => {
  const bytes = Buffer.from(data);
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
};

// 検査のスクリプト全体のハッシュ。entry.sh と同じ計算
export function codeHash(): string {
  const dir = import.meta.dirname;
  const names = readdirSync(dir).filter((n) => !n.startsWith(".") && statSync(join(dir, n)).isFile()).sort();
  return blobId([...names, ...names.map((n) => blobId(readFileSync(join(dir, n))))].join("\n") + "\n");
}

// 設定は、共有の config を直接読む。環境変数や -c での上書きを受け付けない。
export function readSettings(git: Git): Settings {
  const { status, out } = git.try(["config", "--file", join(git.commonDir(), "config"), "--null", "--get-regexp", "^guard\\."]);
  const values = new Map<string, string[]>();
  if (status === 0) {
    for (const entry of out.toString("utf8").split("\0").filter(Boolean)) {
      const cut = entry.indexOf("\n");
      const key = entry.slice(0, cut);
      values.set(key, [...(values.get(key) ?? []), entry.slice(cut + 1)]);
    }
  }
  const phrasesDir = values.get("guard.phrases")?.at(-1);
  const forbidden = values.get("guard.forbid") ?? [];
  if (!phrasesDir || forbidden.length === 0) throw new Stop("検査の設定がありません。オーナーが、端末で node tools/guard/main.ts install <手元の資料のフォルダ> を実行してください");
  if (!values.get("guard.code")?.includes(codeHash())) throw new Stop(`検査のスクリプトが、${UNAPPROVED}`);
  const phrases = loadPhrases(phrasesDir);
  return {
    phrases,
    forbidden: [...forbidden, phrasesDir, basename(phrasesDir)],
    names: distinctiveNames(phrases.names),
    approved: new Set(values.get("guard.allowlist") ?? []),
    entries: new Set(values.get("guard.entry") ?? []),
  };
}

export function loadAllowlist(data: Buffer | undefined, settings: Settings): Allowlist {
  const text = data ?? readFileSync(join(import.meta.dirname, basename(ALLOWLIST_PATH)));
  if (settings.approved && !settings.approved.has(hashOf(text))) throw new Stop(`許可リストが、${UNAPPROVED}`);
  try {
    return parseAllowlist(text.toString("utf8"));
  } catch {
    throw new Stop("許可リストを読めません");
  }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordPattern = (s: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(s)}(?![\\p{L}\\p{N}])`, "iu");

const LOCAL_PATHS = [/(?<![A-Za-z0-9._-])\/(?:Users|home)\/(?!runner\b)[A-Za-z0-9._-]+/, /\/var\/folders\/[a-z0-9_]{2}\//, /\/private\/(?:tmp|var)\//];

const lineOf = (text: string, offset: number) => text.slice(0, offset).split("\n").length;
const readable = (text: string) => text.normalize("NFKC").replace(/\p{Cf}/gu, "");

export function decode(data: Buffer): string | undefined {
  if (data.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    return undefined;
  }
}

export function checkText(where: string, text: string, settings: Settings): Problem[] {
  const problems: Problem[] = [];
  const add = (pattern: RegExp, why: string) => {
    const at = target.search(pattern);
    if (at >= 0) problems.push({ where: `${where}:${lineOf(target, at)}`, why });
  };
  let target = readable(text).replace(/\\\//g, "/").replace(/%2f/gi, "/");
  for (const value of settings.forbidden) {
    if (value.includes("/")) {
      add(new RegExp(escape(value), "iu"), "手元のパスが入っている");
      add(new RegExp(escape(value.replace(/[/.]/g, "-")), "iu"), "手元のパスが入っている");
    } else add(wordPattern(value), "手元の名前が入っている");
  }
  for (const pattern of LOCAL_PATHS) add(pattern, "手元のパスが入っている");
  for (const name of settings.names) add(wordPattern(name), "手元の資料の名前が入っている");
  add(/(?<![a-z0-9])ADR[\s_#-]*\d{2,4}(?!\d)/i, "手元の資料の番号が入っている");
  target = text;
  const match = settings.phrases?.find(text);
  if (match) {
    problems.push({ where: `${where}:${lineOf(text, match.offset)}`, why: `手元の資料と同じ文章が入っている（「${match.fragment}…」、${match.source}）` });
  }
  return problems;
}

export const CLAUDE_MENTION = "Claude の記述が入っている。Co-Authored-By などの行を消す";

export function checkMessage(where: string, text: string, settings: Settings): Problem[] {
  const problems = checkText(where, text, settings);
  if (/^\s*co-authored-by:.*(?:claude|anthropic)|generated with \[?claude|^\s*claude-session:/im.test(text)) {
    problems.push({ where, why: CLAUDE_MENTION });
  }
  return problems;
}

// 画像や図のデータを、文字にして入れたもの。短いものは通す。
function hasEmbedded(text: string): boolean {
  if (/data:(?:image|application|font|audio|video)\/[\w.+-]+[^,"'\s]{0,60},[\w%+/=.-]{200}/i.test(text)) return true;
  if (/"type"\s*:\s*"excalidraw|<mx(?:file|graphmodel)\b/i.test(text)) return true;
  const lower = text.toLowerCase();
  for (let at = lower.indexOf("<svg"); at >= 0; ) {
    const end = lower.indexOf("</svg", at);
    if (end < 0) return false;
    if (end - at >= 400) return true;
    at = lower.indexOf("<svg", end);
  }
  return false;
}

export function checkContent(where: string, data: Buffer, settings: Settings): Problem[] {
  const text = decode(data);
  if (text === undefined) return [{ where, why: "UTF-8 の文章ではない" }];
  return [...(hasEmbedded(text) ? [{ where, why: "画像か図か書体が、文字の形で埋め込まれている" }] : []), ...checkText(where, text, settings)];
}
