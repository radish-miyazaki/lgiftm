// シェルのコマンドを、判定に必要な範囲だけ読み取る。

export type Word = {
  text: string;
  // text から、コマンドの結果で決まる部分を除いたもの
  literal: string;
  // 変数やコマンドの結果など、書かれた文字だけでは決まらない部分がある
  dynamic: boolean;
  // 決まらない部分が、中の cat の結果だけである
  resolvable: boolean;
  // 決まらない部分が、TMPDIR と HOME だけである
  folderOnly: boolean;
  // 中で呼ぶコマンド
  inner: Command[];
};
export type Target = Word & { append: boolean };
export type Heredoc = { text: string; dynamic: boolean };
export type Command = {
  assigns: Word[];
  words: Word[];
  inputs: Word[];
  targets: Target[];
  heredocs: Heredoc[];
  piped: boolean;
  // パイプの前のコマンド
  from: Command | undefined;
};

export class ShellSyntax extends Error {}

const KEYWORDS = new Set(["if", "then", "elif", "else", "fi", "do", "done", "while", "until", "!", "{", "}", "time"]);
const FOLDERS = /^(?:TMPDIR|HOME)$/;
// branch の名前か commit の ID にしかならない形。HEAD と書いたものとして読む
const REVISION = /^\s*git (?:branch --show-current|rev-parse (?:--abbrev-ref |--short(?:=\d+)? |--verify )?[\w@][\w@./~^-]*)\s*$/;
const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"', a: "\x07", e: "\x1b", "0": "\0" };

export function parseShell(source: string, depth = 0): Command[] {
  if (depth > 8) throw new ShellSyntax("入れ子が深すぎる");
  const src = source.replace(/\\\r?\n/g, "");
  const commands: Command[] = [];
  const fresh = (piped = false, from?: Command): Command => ({ assigns: [], words: [], inputs: [], targets: [], heredocs: [], piped, from });
  let command = fresh();
  let word: Word | undefined;
  let redirect: "" | "input" | "output" | "append" | "number" | "heredoc" | "herestring" = "";
  let stripTabs = false;
  const pending: { delimiter: string; quoted: boolean; strip: boolean; owner: Command }[] = [];
  let quotedWord = false;
  let i = 0;

  const open = () => (word ??= { text: "", literal: "", dynamic: false, resolvable: true, folderOnly: true, inner: [] });
  const put = (text: string) => {
    const w = open();
    w.text += text;
    w.literal += text;
  };
  const unknown = (text: string, folder = false) => {
    const w = open();
    w.text += text;
    w.dynamic = true;
    w.resolvable = false;
    if (!folder) w.folderOnly = false;
  };
  const nested = (text: string): Command[] => {
    const inner = parseShell(text, depth + 1);
    commands.push(...inner);
    return inner;
  };
  const endWord = () => {
    if (!word) return;
    if (redirect === "heredoc") pending.push({ delimiter: word.text, quoted: quotedWord, strip: stripTabs, owner: command });
    else if (redirect === "herestring") command.heredocs.push({ text: word.text, dynamic: word.dynamic });
    else if (redirect === "input") command.inputs.push(word);
    else if (redirect === "output" || redirect === "append") command.targets.push({ ...word, append: redirect === "append" });
    else if (redirect === "number") {
      if (!/^(?:\d+|-)$/.test(word.text)) command.targets.push({ ...word, append: false });
    }
    else if (command.words.length === 0 && !quotedWord && KEYWORDS.has(word.text)) void 0;
    else if (command.words.length === 0 && /^[A-Za-z_]\w*\+?=/.test(word.text)) command.assigns.push(word);
    else command.words.push(word);
    word = undefined;
    redirect = "";
    quotedWord = false;
  };
  const endCommand = (piped = false) => {
    endWord();
    const used = command.words.length + command.assigns.length + command.inputs.length + command.targets.length + command.heredocs.length > 0;
    if (used) commands.push(command);
    command = fresh(piped, piped && used ? command : undefined);
  };
  // 開き括弧の次の位置から、対になる閉じ括弧の位置を返す
  const closing = (from: number, openCh: string, closeCh: string, code = openCh === "("): number => {
    let level = 1;
    const docs: { end: string; strip: boolean }[] = [];
    for (let j = from; j < src.length; j++) {
      const ch = src[j]!;
      const doc = code && ch === "<" && src[j - 1] !== "<" ? /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/.exec(src.slice(j, j + 200)) : null;
      const sum = code && ch === "$" ? arithmetic(j) : undefined;
      if (sum !== undefined) j = sum;
      else if (doc) {
        docs.push({ end: (doc[2] ?? doc[3] ?? doc[4])!, strip: doc[1] === "-" });
        j += doc[0].length - 1;
      } else if (ch === "\n" && docs.length > 0) {
        // j は、本文の各行の前の改行を指す
        for (const d of docs.splice(0)) {
          for (let line: string | undefined; line !== d.end; ) {
            if (j >= src.length) throw new ShellSyntax("heredoc が閉じていない");
            const end = src.indexOf("\n", j + 1);
            line = src.slice(j + 1, end < 0 ? src.length : end);
            if (d.strip) line = line.replace(/^\t+/, "");
            j = end < 0 ? src.length : end;
          }
        }
      } else if (code && ch === "#" && /[\s(;]/.test(src[j - 1]!)) {
        while (j + 1 < src.length && src[j + 1] !== "\n") j++;
      } else if (ch === "\\") j++;
      else if (ch === "'" && openCh === "(") {
        j = src.indexOf("'", j + 1);
        if (j < 0) break;
      } else if (ch === '"') {
        for (j++; j < src.length && src[j] !== '"'; j++) {
          if (src[j] === "\\") j++;
          else if (src[j] === "$" && src[j + 1] === "(") j = closing(j + 2, "(", ")");
        }
      } else if (ch === openCh) level++;
      else if (ch === closeCh && --level === 0) return j;
    }
    throw new ShellSyntax("括弧が閉じていない");
  };
  // $((…)) なら、最後の括弧の位置を返す
  const arithmetic = (from: number): number | undefined => {
    if (!src.startsWith("$((", from)) return undefined;
    let end: number;
    try {
      end = closing(from + 3, "(", ")", false);
    } catch {
      return undefined;
    }
    return src[end + 1] === ")" && !/\$\(|`|\b(?:git|gh)\b/i.test(src.slice(from + 3, end)) ? end + 1 : undefined;
  };
  const substitution = (text: string, raw: string) => {
    const w = open();
    const inner = nested(text);
    if (REVISION.test(text)) return put("HEAD");
    w.text += raw;
    w.dynamic = true;
    w.folderOnly = false;
    w.inner.push(...inner);
    const plain = inner.every((c) => (c.words.length === 0 ? c.inputs.length > 0 : c.words[0]!.text === "cat") && c.assigns.length + c.targets.length === 0);
    if (!plain || inner.length === 0) w.resolvable = false;
  };
  const dollar = () => {
    const next = src[i + 1] ?? "";
    const sum = arithmetic(i);
    if (sum !== undefined) {
      unknown(src.slice(i, sum + 1));
      i = sum + 1;
    } else if (next === "(") {
      const end = closing(i + 2, "(", ")");
      substitution(src.slice(i + 2, end), src.slice(i, end + 1));
      i = end + 1;
    } else if (next === "{") {
      const end = closing(i + 2, "{", "}");
      const body = src.slice(i + 2, end);
      if (/\$\(|`/.test(body)) nested(body);
      unknown(`\${${body}}`, FOLDERS.test(body));
      i = end + 1;
    } else if (/[\w@*#?$!-]/.test(next)) {
      const name = /^(?:[A-Za-z_]\w*|.)/.exec(src.slice(i + 1))![0];
      unknown(FOLDERS.test(name) ? `\${${name}}` : `$${name}`, FOLDERS.test(name));
      i += 1 + name.length;
    } else {
      put("$");
      i++;
    }
  };
  const backtick = () => {
    let end = i + 1;
    while (end < src.length && src[end] !== "`") end += src[end] === "\\" ? 2 : 1;
    if (end >= src.length) throw new ShellSyntax("` が閉じていない");
    substitution(src.slice(i + 1, end).replace(/\\([`$\\])/g, "$1"), src.slice(i, end + 1));
    i = end + 1;
  };
  const readHeredocs = () => {
    for (const h of pending.splice(0)) {
      const lines: string[] = [];
      let found = false;
      while (i < src.length) {
        const end = src.indexOf("\n", i);
        let line = src.slice(i, end < 0 ? src.length : end);
        i = end < 0 ? src.length : end + 1;
        if (h.strip) line = line.replace(/^\t+/, "");
        if (line === h.delimiter) {
          found = true;
          break;
        }
        lines.push(line);
      }
      if (!found) throw new ShellSyntax("heredoc が閉じていない");
      const body = lines.join("\n");
      h.owner.heredocs.push({ text: body, dynamic: !h.quoted && /(?<!\\)(?:`|\$[\w@*#?$!({-])/.test(body) });
      if (!h.quoted) {
        for (const m of body.matchAll(/(?<!\\)\$\(/g)) {
          let level = 1;
          let end = m.index + 2;
          for (; end < body.length && level > 0; end++) level += body[end] === "(" ? 1 : body[end] === ")" ? -1 : 0;
          nested(body.slice(m.index + 2, end - 1));
        }
        for (const m of body.matchAll(/(?<!\\)`([^`]*)`/g)) nested(m[1]!);
      }
    }
  };

  while (i < src.length) {
    const ch = src[i]!;
    if (ch === "\n") {
      endCommand();
      i++;
      readHeredocs();
    } else if (ch === " " || ch === "\t" || ch === "\r") {
      endWord();
      i++;
    } else if (ch === "#" && !word) {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (ch === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) throw new ShellSyntax("' が閉じていない");
      put(src.slice(i + 1, end));
      quotedWord = true;
      i = end + 1;
    } else if (ch === "$" && src[i + 1] === "'") {
      open();
      quotedWord = true;
      for (i += 2; src[i] !== "'"; i++) {
        if (i >= src.length) throw new ShellSyntax("' が閉じていない");
        if (src[i] !== "\\") {
          put(src[i]!);
          continue;
        }
        const code = /^\\(?:x([0-9a-f]{1,2})|u([0-9a-f]{1,4})|([0-7]{1,3}))/i.exec(src.slice(i, i + 6));
        if (code) {
          put(String.fromCharCode(code[3] ? parseInt(code[3], 8) : parseInt((code[1] ?? code[2])!, 16)));
          i += code[0].length - 1;
        } else {
          i++;
          put(ESCAPES[src[i] ?? ""] ?? src[i] ?? "");
        }
      }
      i++;
    } else if (ch === '"') {
      open();
      quotedWord = true;
      i++;
      while (src[i] !== '"') {
        if (i >= src.length) throw new ShellSyntax('" が閉じていない');
        if (src[i] === "\\" && /["\\$`]/.test(src[i + 1] ?? "")) {
          put(src[i + 1]!);
          i += 2;
        } else if (src[i] === "$") dollar();
        else if (src[i] === "`") backtick();
        else put(src[i++]!);
      }
      i++;
    } else if (ch === "\\") {
      put(src[i + 1] ?? "");
      quotedWord = true;
      i += 2;
    } else if (ch === "$") dollar();
    else if (ch === "`") backtick();
    else if ((ch === "<" || ch === ">") && src[i + 1] === "(") {
      const end = closing(i + 2, "(", ")");
      substitution(src.slice(i + 2, end), src.slice(i, end + 1));
      i = end + 1;
    } else if (ch === "<" || ch === ">" || (ch === "&" && src[i + 1] === ">")) {
      if (word && /^\d+$/.test(word.text)) word = undefined;
      endWord();
      const op = /^(?:<<<|<<-|<<|<>|<&|<|&>>|&>|>>|>&|>\||>)/.exec(src.slice(i))![0];
      i += op.length;
      redirect = op === "<<<" ? "herestring" : op.startsWith("<<") ? "heredoc" : /^[<>]&$/.test(op) ? "number" : op === "<" ? "input" : op.includes(">>") ? "append" : "output";
      stripTabs = op === "<<-";
    } else if (ch === ";" || ch === "&" || ch === "|" || ch === "(" || ch === ")") {
      const pipe = ch === "|" && src[i + 1] !== "|";
      endCommand(pipe);
      i += src[i + 1] === ch || (pipe && src[i + 1] === "&") ? 2 : 1;
    } else {
      const w = open();
      if (ch === "{" && /^\{[^{}\s]*(?:,|\.\.)[^{}\s]*\}/.test(src.slice(i))) {
        w.dynamic = true;
        w.resolvable = false;
        w.folderOnly = false;
      }
      put(ch);
      i++;
    }
  }
  endCommand();
  if (pending.length > 0) throw new ShellSyntax("heredoc が閉じていない");
  return commands;
}
