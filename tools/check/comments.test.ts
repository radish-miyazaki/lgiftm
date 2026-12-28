import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutComments } from "./comments.ts";

test("行のコメントと、ブロックのコメントを、空白 1 つに置き換える", () => {
  const cases = [
    ["// a\nb", " \nb"],
    ["a; //b\nc", "a;  \nc"],
    ["/* a\n b */c", " c"],
    ["/** a */\nb /* c */ + d", " \nb   + d"],
    ["a/* b */in c", "a in c"],
    ["#!/usr/bin/env node\n// a\nb", " \n \nb"],
    // 先に始まったほうのコメントとして読む
    ["a; // image/*\nb;\n/** c */", "a;  \nb;\n "],
    ["/* // */ a", "  a"],
    ["a; // it's\nb; // it's", "a;  \nb;  "],
    // 割り算を、正規表現の始まりとして読まない
    ["a / 2; // b/**/*.ts\nc;\n/** d */", "a / 2;  \nc;\n "],
    // 文字列と正規表現の後ろ
    ['"/*"; // a', '"/*";  '],
    [String.raw`"\\"; // a`, String.raw`"\\";  `],
    ["`a`; /* b */ c", "`a`;   c"],
    ["/[/]/; // a", "/[/]/;  "],
    ["const a: Array<string> = []; // b", "const a: Array<string> = [];  "],
  ];
  for (const [code, expected] of cases) assert.equal(withoutComments(code!), expected, code);
});

test("文字列と正規表現の中は消さない", () => {
  const cases = [
    'const a = "image/*";\nb;\nconst c = "*/";',
    "const a = 'image/*';\nb;\nconst c = '*/';",
    "const a = `image/*\n//`;\nb;\nconst c = `*/`;",
    'const a = "https://example.com";',
    // 「\」の後ろの引用符では、文字列が終わらない
    String.raw`const a = "\" // b";`,
    String.raw`const a = '\' // b';`,
    "const a = `\\` // b`;",
    "const a = `${b ? `https://${c}` : `/*`} // d`;\ne;\nconst f = `*/`;",
    String.raw`const a = /\/\*/; b; /\*\//;`,
    'const a = /[/*"]/; b; /[*/"]/;',
    "const a = /[`]/;\nconst b = `//`;",
    "const a = b / c / d;",
  ];
  for (const code of cases) assert.equal(withoutComments(code), code);
});

test("構文を読めなければ失敗する", () => {
  for (const code of ["const a = ;", 'const a = "b', "/* a"]) assert.throws(() => withoutComments(code), code);
});
