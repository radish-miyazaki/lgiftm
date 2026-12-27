// 手元の資料と、まとまって一致する文章を探す。
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { isDocumentPath } from "./paths.ts";
import { Stop } from "./stop.ts";

// 一致とみなす長さ。かなと漢字は 2、ほかの文字と数字は 1 と数える。
// 英数字がほとんどの範囲は、設定の名前やヘッダーの値でも一致するので、長く取る。
export type Limits = { mixed: number; latin: number };
export const LIMITS: Limits = { mixed: 32, latin: 60 };
const MIN_WIDE = 6;

const LETTER = /[\p{L}\p{N}]/u;
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u;

export type Normalized = { text: string; offsets: number[] };
export type Match = { offset: number; fragment: string; source: string };

const blank = (s: string) => " ".repeat(s.length);

// 同じ文章が、書き方の違いで別物に見えないようにする。長さは変えず、不要な部分を空白で埋める。
function blankOut(text: string): string {
  const put = (s: string, value: string) => (value + blank(s)).slice(0, Math.max(s.length, value.length));
  const fromCode = (s: string, code: number) => (code > 0 && code <= 0x10ffff ? put(s, String.fromCodePoint(code)) : blank(s));
  return text
    .replace(/\bhttps?:\/\/[^\s"'<>`)\]、。」）]+/g, blank)
    .replace(/\]\([^()\n]*\)/g, blank)
    .replace(/\\u\{([0-9a-f]{1,6})\}/gi, (s, hex) => fromCode(s, parseInt(hex, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (s, hex) => fromCode(s, parseInt(hex, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (s, hex) => fromCode(s, parseInt(hex, 16)))
    .replace(/\\([0-9a-f]{4,6}) ?/gi, (s, hex) => fromCode(s, parseInt(hex, 16)))
    .replace(/\\[nrtfv0]/g, blank)
    .replace(/&#x([0-9a-f]{1,6});/gi, (s, hex) => fromCode(s, parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (s, dec) => fromCode(s, Number(dec)))
    .replace(/&[a-z][a-z0-9]{1,30};/gi, blank)
    .replace(/(?:%[0-9a-f]{2})+/gi, (s) => {
      try {
        return put(s, decodeURIComponent(s));
      } catch {
        return s;
      }
    })
    .replace(/^[ \t]*(?:(?:\/\/+|\/?\*+|#+|--|>)[ \t]*)?(?:[-*+]|\d{1,3}[.)])[ \t]/gm, blank);
}

// 濁点などの結合文字を落とし、文字と数字だけにする。
function squeeze(text: string, wanted: RegExp): Normalized {
  const out: string[] = [];
  const offsets: number[] = [];
  let at = 0;
  for (const raw of text) {
    for (const ch of raw.normalize("NFKD").toLowerCase()) {
      if (wanted.test(ch)) {
        for (let i = 0; i < ch.length; i++) {
          out.push(ch[i]!);
          offsets.push(at);
        }
      }
    }
    at += raw.length;
  }
  return { text: out.join(""), offsets };
}

// 1 つの文章を、タグを丸ごと除いた形、属性の値を残した形、かなと漢字だけの形にする。
export function normalize(text: string): Normalized[] {
  const plain = blankOut(text);
  const noTags = plain.replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi, blank);
  const noTagNames = plain.replace(/<\/?[a-z][a-z0-9-]*/gi, blank);
  const forms = [squeeze(noTags, LETTER), squeeze(plain, WIDE)];
  if (noTagNames !== noTags) forms.push(squeeze(noTagNames, LETTER));
  return forms;
}

// それぞれの位置から、重みが基準に届くまでの最短の範囲を返す。
function* windows(text: string, weight: number, minWide: number): Generator<[number, number]> {
  const wide = Uint8Array.from({ length: text.length }, (_, i) => (WIDE.test(text[i]!) ? 1 : 0));
  let end = 0;
  let sum = 0;
  let wides = 0;
  for (let start = 0; start < text.length; start++) {
    while (sum < weight && end < text.length) {
      sum += 1 + wide[end]!;
      wides += wide[end++]!;
    }
    if (sum < weight) return;
    if (wides >= minWide) yield [start, end];
    sum -= 1 + wide[start]!;
    wides -= wide[start]!;
  }
}

function* allWindows(text: string, limits: Limits): Generator<[number, number]> {
  yield* windows(text, limits.mixed, MIN_WIDE);
  yield* windows(text, limits.latin, 0);
}

export class PhraseIndex {
  #grams = new Set<string>();
  #sources: { name: string; text: string }[] = [];
  readonly limits: Limits;

  constructor(limits = LIMITS) {
    this.limits = limits;
  }

  add(name: string, text: string): void {
    for (const form of normalize(text)) {
      this.#sources.push({ name, text: form.text });
      for (const [s, e] of allWindows(form.text, this.limits)) this.#grams.add(form.text.slice(s, e));
    }
  }

  get size(): number {
    return this.#grams.size;
  }

  get names(): string[] {
    return [...new Set(this.#sources.map((s) => s.name))];
  }

  find(text: string): Match | undefined {
    for (const form of normalize(text)) {
      for (const [s, e] of allWindows(form.text, this.limits)) {
        const gram = form.text.slice(s, e);
        if (!this.#grams.has(gram)) continue;
        const source = this.#sources.find((d) => d.text.includes(gram));
        return { offset: form.offsets[s]!, fragment: [...gram].slice(0, 8).join(""), source: source?.name ?? "?" };
      }
    }
    return undefined;
  }
}

const SKIP_DIRS = new Set([".git", "node_modules"]);
const BINARY = /\.(?:png|jpe?g|gif|webp|avif|bmp|tiff?|hei[cf]|ico|psd|ai|zip|tar|gz|tgz|bz2|xz|zst|7z|rar|dmg|pdf|docx?|xlsx?|pptx?|pages|key|numbers|sketch|fig)$/i;

// 資料のフォルダから、文章のファイルをすべて読む。1 つでも読めなければ止める。
// 照合に使えないファイルは、skipped に名前を入れる。
export function loadPhrases(root: string, skipped: string[] = [], limits = LIMITS): PhraseIndex {
  const index = new PhraseIndex(limits);
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = relative(root, path);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path);
      } else if (!entry.isFile()) throw new Stop(`照合に使う手元の資料に、通常のファイルではないものがあります（${name}）`);
      else if (BINARY.test(entry.name) || entry.name === ".DS_Store" || !isDocumentPath(entry.name)) skipped.push(name);
      else index.add(name, decodeText(readFileSync(path), name));
    }
  };
  try {
    if (!lstatSync(root).isDirectory()) throw new Error("フォルダではない");
    walk(root);
  } catch (error) {
    if (error instanceof Stop) throw error;
    throw new Stop(`照合に使う手元の資料を読めません（${(error as NodeJS.ErrnoException).code ?? "不明"}）`);
  }
  if (index.size === 0) throw new Stop("照合に使う手元の資料が見つかりません");
  return index;
}

function decodeText(data: Buffer, name: string): string {
  const encoding = data[0] === 0xff && data[1] === 0xfe ? "utf-16le" : data[0] === 0xfe && data[1] === 0xff ? "utf-16be" : "utf-8";
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(data);
    if (!text.includes("\0")) return text;
  } catch {
    // 下で止める
  }
  throw new Stop(`照合に使う手元の資料を、文章として読めません（${name}）`);
}

// 資料のファイル名のうち、どこにでもある名前を除いたもの。
export function distinctiveNames(names: string[]): string[] {
  const common = new Set("readme.md claude.md agents.md index.md changelog.md contributing.md license.md security.md".split(" "));
  return [...new Set(names.map((n) => basename(n)))].filter((n) => /\.mdx?$/i.test(n) && !common.has(n.toLowerCase()));
}
