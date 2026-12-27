import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadPhrases, PhraseIndex } from "../phrases.ts";
import { STORY, STORY_EN, tempDir } from "./helper.ts";

const index = new PhraseIndex();
index.add("TALE.md", `# むかし話\n\n1. **${STORY.slice(0, 20)}**${STORY.slice(20)}\n`);
index.add("story.txt", STORY_EN);
const DAKUTEN = "ずぶぬれのペンギンが、ぶどう畑のベンチで、どらやきをがぶがぶ食べている。";
index.add("penguin.md", DAKUTEN);
index.add("list.md", "- 赤い屋根の小屋で、しずくを数える\n- 青い帆の船で、波の音を書きとめる\n");

const every = (n: number, s: string, glue: string) => [...s].map((c, i) => (i > 0 && i % n === 0 ? glue + c : c)).join("");

describe("書き方を変えても見つける", () => {
  const variants: Record<string, string> = {
    そのまま: STORY,
    途中だけ: `前置き。${STORY.slice(8, 32)}`,
    改行と字下げ: every(9, STORY, "\n    "),
    行コメント: every(9, STORY, "\n// "),
    ブロックコメント: every(9, STORY, "\n * "),
    句読点なし: STORY.replace(/[、。]/g, ""),
    別の句読点: STORY.replace(/、/g, "，").replace(/。/g, "．"),
    "Markdown の記号": every(6, STORY, "**"),
    HTML: every(9, STORY, "<br>"),
    "文字列の連結": every(9, STORY, '" +\n  "'),
    "改行の escape": every(9, STORY, "\\n"),
    "Unicode の escape": [...STORY].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""),
    "CSS の escape": [...STORY].map((c) => `\\${c.charCodeAt(0).toString(16).padStart(4, "0")} `).join(""),
    "文字の参照": [...STORY].map((c) => `&#${c.charCodeAt(0)};`).join(""),
    "URL の符号化": encodeURIComponent(STORY),
    ゼロ幅の空白: every(1, STORY, "\u200b"),
    分解した濁点: DAKUTEN.normalize("NFD"),
    濁点を別の文字で書く: DAKUTEN.normalize("NFD").replaceAll("\u3099", "゛"),
    属性の値: `<p title="${STORY}">x</p>`,
    "JSX の属性": `<Card text={"${STORY}"} />`,
    コードをはさむ: every(9, STORY, " */ f(1); /* "),
    リンク: every(9, STORY, "](https://example.invalid/a)["),
    名前つきの文字の参照: every(9, STORY, "&nbsp;"),
    英文の大文字: STORY_EN.toUpperCase(),
    全角の英字: STORY_EN.replace(/[a-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)),
    箇条書きの番号: "1. 赤い屋根の小屋で、しずくを数える\n2. 青い帆の船で、波の音を書きとめる\n",
  };
  for (const [name, text] of Object.entries(variants)) test(name, () => assert.ok(index.find(text)));
});

describe("誤って止めない", () => {
  const fine: Record<string, string> = {
    短い言い回し: "毎朝五時に起きて、走ります。",
    "別の文章": "猫が窓辺で昼寝をしていると、郵便屋さんが手紙を届けに来ました。",
    "短い英文": "The lighthouse dog polishes the lens.",
    コード: "export const a = (b: number) => b * 2;",
    空: "",
  };
  for (const [name, text] of Object.entries(fine)) test(name, () => assert.equal(index.find(text), undefined));
});

describe("資料の読み込み", () => {
  const load = (path: string, data: string | Buffer) => {
    const dir = tempDir();
    writeFileSync(join(dir, "base.md"), STORY_EN);
    writeFileSync(join(dir, path), data);
    const skipped: string[] = [];
    return { index: loadPhrases(dir, skipped), skipped };
  };
  test("UTF-16 の資料", () => assert.ok(load("a.txt", Buffer.from(`\ufeff${STORY}`, "utf16le")).index.find(STORY)));
  test("読めない文字の資料", () => assert.throws(() => load("a.md", Buffer.from([0x82, 0xa0, 0x82, 0xa2])), /文章として読めません/));
  test("照合に使わないファイルを数える", () => assert.deepEqual(load("a.png", "x").skipped, ["a.png"]));
  test("symlink の資料", () => {
    const dir = tempDir();
    symlinkSync("/dev/null", join(dir, "a.md"));
    assert.throws(() => loadPhrases(dir), /通常のファイルではない/);
  });
});

test("出力に出すのは、短い断片と場所だけ", () => {
  const match = index.find(`一行目\n${STORY}`)!;
  assert.ok(match.fragment.length <= 8);
  assert.equal(match.source, "TALE.md");
  assert.equal(match.offset, 4);
});
