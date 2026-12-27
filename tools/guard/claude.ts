// Claude Code の PreToolUse hook。git と gh の操作を、実行の前に調べる。
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { checkCommits, checkStaged } from "./commits.ts";
import { type Deadline, Git, repositoryOf } from "./git.ts";
import { HOOKS, isInstalled } from "./install.ts";
import { checkPath, isDocumentPath } from "./paths.ts";
import { checkMessage, CLAUDE_MENTION, decode, loadAllowlist, type Problem, readSettings, type Settings } from "./rules.ts";
import { type Command, type Heredoc, parseShell, ShellSyntax, type Word } from "./shell.ts";

const setOf = (words: string) => new Set(words.split(" "));

const READERS = setOf("cat head tail less more ls stat file wc grep egrep fgrep rg ag diff cmp shasum md5 echo printf jq cut sort uniq tr true test [ pwd which type");
const SHELLS = setOf("sh bash zsh dash ksh fish");
const INTERPRETERS = /^(?:node|deno|bun|tsx|python[\d.]*|ruby|perl|osascript|php|awk|gawk)$/;
const BYPASS = /--no-veri|core\.hooks|hookspath|send-pack|http-push|GIT_CONFIG|disableAllHooks|\bgit\b[^\n;&|]*\bcommit\b[^\n;&|]*[\s'"]-[aeiopqsvz]*n[a-z]*\b/i;
const BYPASSED = "検査を通らずに commit か push をする指定がある";
const GIT_ENV = /^(?:export )?(?:GIT_CONFIG\w*|GIT_EXEC_PATH|GIT_TEMPLATE_DIR|GUARD_\w*)\+?=/;
const GIT_PLACE = /^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE)=/;
const GIT_READ = setOf("diff show log status add ls-files ls-tree check-ignore check-attr blame cat-file grep rev-parse");
// 実行の前の staged や branch が、実行のときとは変わる操作
const GIT_REWRITE = setOf("reset restore rm mv checkout switch stash rebase merge pull cherry-pick revert am apply read-tree update-index update-ref filter-branch");
const HOOK_WRITE = "Git hook か Git の設定を書き換えようとしている";

const GH_READ = setOf("view list status diff checks checkout clone watch search browse download verify help version --version --help");
// 公開される文章を送らないもの
const GH_PRIVATE = setOf("auth config cache run secret variable ssh-key gpg-key extension completion attestation");
const GH_TEXT = setOf("--title -t --body -b --notes -n --description -d --subject --comment -c --field --raw-field --message --reason --name");
const GH_FILE = setOf("--body-file --notes-file --input --template --recover");
const GH_RELEASE_VALUES = setOf("--title -t --notes -n --notes-file -F --target --discussion-category --notes-start-tag --repo -R");
// API で、ファイルや履歴を直接置く場所
const API_FILES = /^(?:contents|git|merges|merge-upstream)$|^releases\/[^/]+\/assets/;
const HIDDEN = "GitHub に送る文章に変数があり、確かめられない。文章をそのまま書くか、先に別のコマンドでファイルに書き、そのパスをそのまま渡す";
const UNREAD = "GitHub に送るファイルを読めない。先に別のコマンドでファイルに書き、そのパスをそのまま渡す";

const name = (w: Word | undefined) => basename(w?.text ?? "").toLowerCase();
const isOption = (w: Word) => w.text.startsWith("-") && w.text !== "-";
const isNoVerify = (text: string) => text.length >= 6 && "--no-verify".startsWith(text.split("=")[0]!);
const startsUnknown = (text: string) => /^[$`]/.test(text);
// 先頭の size 文字を除いた残り
const rest = (w: Word, size: number): Word => ({ ...w, text: w.text.slice(size), literal: w.literal.slice(size) });
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

class Inspector {
  #settings: Settings | undefined;
  readonly common: string;
  readonly deadline: Deadline;
  problems: Problem[] = [];
  dir: string;
  dirKnown = true;
  // ここまでに読んだコマンド
  readonly past: Command[] = [];
  // 同じ行で作るファイルの中身。決められないものは undefined
  readonly created = new Map<string, string | undefined>();
  rewritten = false;

  constructor(dir: string, deadline: Deadline) {
    this.dir = dir;
    this.deadline = deadline;
    const own = repositoryOf(import.meta.dirname);
    if (!own) throw new Error("検査がリポジトリの中にない");
    this.common = own.common;
  }

  // git と gh の操作を調べるときだけ読む。読めなければ止まる
  get settings(): Settings {
    return (this.#settings ??= readSettings(new Git(import.meta.dirname, this.deadline)));
  }

  deny(why: string, where = "コマンド"): void {
    this.problems.push({ where, why });
  }

  source(text: string, depth = 0): void {
    if (depth > 6) return this.deny("入れ子が深すぎて、中身を確かめられない");
    let commands: Command[];
    try {
      commands = parseShell(text);
    } catch (error) {
      if (!(error instanceof ShellSyntax)) throw error;
      if (/\b(?:git|gh)\b/i.test(text) || BYPASS.test(text)) this.deny(`コマンドを読み取れない（${error.message}）`);
      return;
    }
    for (const command of commands) {
      this.command(command, text, depth);
      this.remember(command);
    }
  }

  command(command: Command, source: string, depth: number): void {
    const { words, assigns, targets, heredocs } = command;
    if (assigns.some((w) => GIT_ENV.test(w.text))) this.deny("git の設定を環境変数で変えようとしている");
    if (assigns.some((w) => BYPASS.test(w.literal))) this.deny(BYPASSED);
    if (targets.some((w) => this.isHookFile(w.text))) this.deny(HOOK_WRITE);
    for (const w of targets) for (const path of this.paths(w)?.slice(0, 1) ?? []) this.document(path);
    if (targets.length > 0 && /disableAllHooks/i.test([...words.map((w) => w.text), ...heredocs.map((h) => h.text)].join("\n"))) this.deny(HOOK_WRITE);
    const first = words[0];
    if (!first) return;
    const head = name(first);

    if (head === "cd" || head === "pushd") return this.enter(words.slice(1).find((w) => !w.text.startsWith("-")));
    if (READERS.has(head) && !first.dynamic) return;
    if (head === "sed" && words[1]?.text === "-n" && /^[\d,$]+p$/.test(words[2]?.text ?? "")) return;
    if (first.dynamic && words.some((w) => /^(?:commit|push|pr|issue|release|api|gist|repo)$/.test(w.text))) return this.deny("実行するコマンドの名前が変数になっている");
    if (words.some((w) => GIT_ENV.test(w.text))) this.deny("git の設定を環境変数で変えようとしている");
    if (head === "alias" && words.some((w) => /=[^]*\b(?:git|gh)\b/.test(w.text))) return this.deny("git と gh に別名を付けない");

    // env、rtk、xargs などを前に付けた形も、git や gh の位置から読む
    const at = words.findIndex((w) => ["git", "gh"].includes(name(w)));
    const shellAt = words.findIndex((w) => SHELLS.has(name(w)));
    if (head === "eval") {
      for (const w of words.slice(1)) for (const text of this.texts(w)?.slice(1) ?? []) this.source(text, depth + 1);
      return this.source(words.slice(1).map((w) => w.text).join(" "), depth + 1);
    }
    if (head === "jj") return this.deny("commit と push は git で行う");
    if (shellAt >= 0 && (at < 0 || shellAt < at)) return this.shell(words.slice(shellAt + 1), command, source, depth);
    if (head === "source" || head === ".") this.script(words[1], depth);
    else if (first.text.includes("/") && at !== 0 && /^#!.*\b(?:sh|bash|zsh|dash|ksh)\b/.test(this.fileText(first) ?? "")) this.script(first, depth);
    if (at >= 0) {
      if (assigns.some((w) => GIT_PLACE.test(w.text)) || words.slice(0, at).some((w) => GIT_PLACE.test(w.text))) this.dirKnown = false;
      if (name(words[at]) === "git") return this.gitCommand(words.slice(at + 1), depth);
      return this.gh(words.slice(at + 1), command, words.slice(0, at).some((w) => name(w) === "xargs" || name(w) === "parallel"));
    }
    this.other(head, command, source);
  }

  // git、gh、シェルのどれでもないコマンド
  other(head: string, command: Command, source: string): void {
    const { words, heredocs } = command;
    const texts = [...words.map((w) => w.text), ...heredocs.map((h) => h.text)];
    if (texts.some((t) => BYPASS.test(t))) this.deny(BYPASSED);
    if (words.some((w) => this.isHookFile(w.text))) this.deny(HOOK_WRITE);
    if (/--(?:git-common-dir|git-path|git-dir|absolute-git-dir)\b/.test(source) && /hooks|config/.test(source) && words.some((w) => w.dynamic || /hooks|config/.test(w.text))) this.deny(HOOK_WRITE);
    else if (/\.git\b(?!hub|ignore|attributes|keep)/.test(source) && words.some((w) => w.dynamic && /(?:^|[/)}\s])(?:hooks|config)(?:$|[/\s])/.test(w.text))) this.deny(HOOK_WRITE);
    const actsOnFolder = !["du", "tree"].includes(head) && (head !== "find" || texts.some((t) => /^-(?:delete|exec|execdir|ok|okdir|fprint\w*)$/.test(t)));
    if (actsOnFolder && words.some((w, i) => i > 0 && !w.dynamic && w.text !== "" && this.isGitFolder(w.text))) this.deny(HOOK_WRITE);

    const inGuard = this.dirKnown && this.isGuardFile(this.dir);
    if (words.some((w) => this.isGuardFile(w.text) && basename(w.text) === "main.ts") && texts.some((t) => /^(?:install|approve)$/.test(t))) {
      this.deny("検査の設置と承認は、オーナーが端末で行う");
    }
    if (head === "make") {
      for (const file of ["Makefile", "makefile", "GNUmakefile"]) this.runs(file);
      for (const w of words.slice(1)) this.runs(w.text);
    }
    if (/^(?:npm|pnpm|yarn|bun)$/.test(head)) this.runs("package.json");
    if (INTERPRETERS.test(head)) {
      for (const text of [...texts, ...this.standardInput(command).filter((t) => t !== undefined)]) this.program(text, inGuard);
      for (const w of [...words.slice(1), ...command.inputs]) if (!this.isGuardFile(w.text)) this.runs(w.text, inGuard);
    }
    if (/^(?:curl|wget|http|https|xh)$/.test(head) && texts.some((t) => /(?:api|uploads|gist)\.github\.com/i.test(t))) {
      if (texts.some((t) => /^(?:-[a-zA-Z]*[dFTX]|--(?:data|form|json|upload|request|post|body|method))/.test(t))) this.deny("GitHub への書き込みは gh で行う");
    }
  }

  // シェル以外の言語で書かれた中身
  program(text: string, inGuard: boolean, where?: string): void {
    if (BYPASS.test(text)) this.deny(BYPASSED, where);
    if (/install\.ts/.test(text) && (inGuard || /tools\/guard/.test(text))) this.deny("検査の設置と承認は、オーナーが端末で行う", where);
    if (/(?:spawn|exec|system|run|call|popen|check_output)\w*\s*\(\s*\[?\s*["'`](?:[^"'`\s]*\/)?gh\b/i.test(text)) this.deny("gh は、シェルから直接呼ぶ", where);
    if (/(?:api|uploads)\.github\.com/i.test(text) && /\b(?:POST|PUT|PATCH|DELETE)\b|\bdata\s*=/.test(text)) this.deny("GitHub への書き込みは gh で行う", where);
  }

  runs(path: string, inGuard = false): void {
    const file = this.readFile(path);
    if (file) this.program(file, inGuard, path);
  }

  shell(args: Word[], command: Command, source: string, depth: number): void {
    const c = args.findIndex((w) => /^-[a-z]*c[a-z]*$/i.test(w.text));
    const script = args[c + 1];
    if (c >= 0) {
      if (!script) return;
      const texts = this.texts(script);
      if (!texts && /^(?:\$\{?\w+\}?|\$\([^]*\)|`[^]*`)$/.test(script.text.trim())) this.deny("シェルに渡す中身が変数になっている");
      for (const text of texts?.slice(1) ?? []) this.source(text, depth + 1);
      return this.source(script.text, depth + 1);
    }
    const file = args.find((w) => !w.text.startsWith("-"));
    if (file) return this.script(file, depth);
    const given = this.standardInput(command);
    for (const text of given) if (text !== undefined) this.source(text, depth + 1);
    if (given.includes(undefined) && (BYPASS.test(source) || /\bgit\b[^]*\b(?:commit|push)\b/.test(source))) this.deny("commit と push は、シェルに流し込まずに書く");
  }

  script(file: Word | undefined, depth: number): void {
    const text = file && this.fileText(file);
    if (text) this.source(text, depth + 1);
  }

  enter(to: Word | undefined): void {
    const top = /^\$\(git rev-parse --show-toplevel\)(\/[^$`]*)?$/.exec(to?.text ?? "");
    const found = top ? [repositoryOf(this.dir)?.top].flatMap((t) => (t ? [join(t, top[1] ?? "")] : [])) : ((to && this.paths(to)) ?? []);
    const dir = found.length > 1 ? found.find((p) => existsSync(p)) : found[0];
    this.dirKnown = dir !== undefined && (this.dirKnown || !!to?.text.startsWith("/"));
    if (dir) this.dir = dir;
  }

  gitCommand(words: Word[], depth: number): void {
    let dir = this.dir;
    let known = this.dirKnown;
    let i = 0;
    for (; i < words.length && words[i]!.text.startsWith("-"); i++) {
      const cut = words[i]!.text.indexOf("=");
      const option = cut < 0 ? words[i]!.text : words[i]!.text.slice(0, cut);
      const takesValue = ["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--attr-source"].includes(option);
      const value = !takesValue ? undefined : cut < 0 ? words[++i] : rest(words[i]!, cut + 1);
      if (option === "-C" && value) {
        const found = this.paths(value, dir)?.find((p) => existsSync(p));
        if (found) dir = found;
        else known = false;
      }
      if (option === "--git-dir" || option === "--work-tree") known = false;
      if (option === "--exec-path" && cut >= 0) this.deny("git の実行ファイルの場所を変えようとしている");
      if ((option === "-c" || option === "--config-env") && value && (startsUnknown(value.text) || this.isGuardedKey(value.text))) this.deny("Git hook の設定を変えようとしている");
    }
    const sub = words[i];
    const args = words.slice(i + 1);
    if (!sub) return;
    if (sub.dynamic) return this.deny("git の操作の名前が変数になっている");
    // commit のパスは staged として調べる
    if (sub.text !== "commit" && !GIT_READ.has(sub.text) && args.some((w) => this.isHookFile(w.text))) this.deny(HOOK_WRITE);

    switch (sub.text) {
      case "commit":
        return this.commit(args, dir, known);
      case "push":
        return this.push(args, dir, known);
      case "send-pack":
      case "http-push":
        return this.deny("push は git push で行う");
      case "config":
        return this.config(args);
    }
    if (GIT_REWRITE.has(sub.text)) this.rewritten = true;
    if (["merge", "pull", "rebase", "am", "cherry-pick", "revert"].includes(sub.text)) {
      if (args.some((w) => isNoVerify(w.text) || (sub.text === "am" && /^-[a-z0-9]*n/.test(w.text)))) this.deny("検査を飛ばす指定がある");
      return;
    }
    this.alias(sub, args, dir, depth);
  }

  config(args: Word[]): void {
    const texts = args.map((w) => w.text);
    if (texts.some((t) => ["-e", "--edit", "edit"].includes(t))) return this.deny("Git の設定を編集しようとしている");
    if (texts.some((t) => ["--get", "--get-all", "--get-regexp", "--list", "-l", "get", "list"].includes(t))) return;
    const plain = args.filter((w) => !w.text.startsWith("-"));
    const key = plain.find((w) => startsUnknown(w.text) || this.isGuardedKey(w.text) || /^(?:guard|core|hook|include|alias)$/i.test(w.text));
    if (key && (plain.length > 1 || texts.some((t) => /^--(?:unset|remove|rename|replace|add)/.test(t)))) this.deny("Git hook か検査の設定を変えようとしている");
  }

  alias(sub: Word, args: Word[], dir: string, depth: number): void {
    if (!/^[\w-]+$/.test(sub.text) || !existsSync(dir)) return;
    const found = new Git(dir, this.deadline).try(["config", "--get", `alias.${sub.text}`]);
    if (found.status !== 0) return;
    if (depth > 4) return this.deny("別名をたどりきれない");
    const value = found.out.toString("utf8").trim();
    if (value.startsWith("!")) return this.source([value.slice(1), ...args.map((w) => `'${w.text.replaceAll("'", "'\\''")}'`)].join(" "), depth + 1);
    this.gitCommand([...(parseShell(value)[0]?.words ?? []), ...args], depth + 1);
  }

  commit(args: Word[], dir: string, known: boolean): void {
    const longValue = /^--(?:message|file|author|date|template|reuse-message|reedit-message|fixup|squash|trailer|cleanup|pathspec-from-file)$/;
    const messages: Word[] = [];
    const files: Word[] = [];
    let hasPaths = false;
    for (let i = 0; i < args.length; i++) {
      const w = args[i]!;
      if (w.text === "--") {
        hasPaths = i + 1 < args.length;
        break;
      }
      if (isNoVerify(w.text)) return this.deny("検査を飛ばす指定がある");
      if (w.text.startsWith("--message=")) messages.push(rest(w, 10));
      else if (w.text.startsWith("--file=")) files.push(rest(w, 7));
      else if (longValue.test(w.text)) {
        const value = args[++i];
        if (value && (w.text === "--message" || w.text === "--trailer")) messages.push(value);
        if (value && w.text === "--file") files.push(value);
      } else if (/^-[a-zA-Z]/.test(w.text)) {
        for (let j = 1; j < w.text.length; j++) {
          const flag = w.text[j]!;
          if (flag === "n") return this.deny("検査を飛ばす指定がある");
          if ("Su".includes(flag)) break;
          if ("mFCct".includes(flag)) {
            const value = j + 1 < w.text.length ? rest(w, j + 1) : args[++i];
            if (value && flag === "m") messages.push(value);
            if (value && flag === "F") files.push(value);
            break;
          }
        }
      } else if (w.dynamic) return this.deny("commit の指定に変数があり、確かめられない");
      else if (!w.text.startsWith("-")) hasPaths = true;
    }
    // ここで読めない文章は、Git hook が commit の前に調べる
    const texts = [...messages.flatMap((m) => this.texts(m) ?? []), ...files.flatMap((f) => this.fileText(f) ?? [])];
    for (const text of texts) this.problems.push(...checkMessage("commit メッセージ", text, this.settings));
    const inside = this.target(dir) === this.common;
    if (known && !inside) return;
    if (!this.requireHooks(known ? dir : import.meta.dirname)) return;
    // staged が実行のときに変わるなら、Git hook だけに任せる
    if (known && !hasPaths && !this.rewritten && this.problems.length === 0) this.problems.push(...checkStaged(new Git(dir, this.deadline), this.settings));
  }

  push(args: Word[], dir: string, known: boolean): void {
    const refs: string[] = [];
    let all = false;
    let deletes = false;
    for (let i = 0; i < args.length; i++) {
      const w = args[i]!;
      if (isNoVerify(w.text)) return this.deny("検査を飛ばす指定がある");
      if (w.dynamic) return this.deny("push の指定に変数があり、確かめられない。branch の名前をそのまま書く");
      if (/^(?:--all|--branches|--mirror|--tags|--follow-tags)$/.test(w.text)) all = true;
      else if (/^(?:-d|--delete)$/.test(w.text)) deletes = true;
      else if (/^(?:-o|--push-option|--repo|--receive-pack|--exec)$/.test(w.text)) i++;
      else if (!w.text.startsWith("-")) refs.push(w.text);
    }
    if (!known || this.target(dir) !== this.common) return this.deny("push は、このリポジトリの中で、場所を変数にせずに行う");
    if (!this.requireHooks(dir)) return;
    void this.settings;
    if (deletes || this.rewritten) return;
    const git = new Git(dir, this.deadline);
    const tips = new Set<string>();
    const names = refs.length > 1 ? refs.slice(1).map((r) => r.replace(/^\+/, "").split(":")[0]!).filter(Boolean) : ["HEAD"];
    for (const ref of names) {
      const found = git.try(["rev-parse", "-q", "--verify", `${ref}^{commit}`]);
      if (found.status === 0) tips.add(found.out.toString("utf8").trim());
    }
    if (all) for (const oid of git.line(["for-each-ref", "--format=%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)", "refs/heads", "refs/tags"]).split("\n").filter(Boolean)) tips.add(oid);
    const remote = git.line(["for-each-ref", "--format=%(objectname)", "refs/remotes"]).split("\n").filter(Boolean);
    this.problems.push(...checkCommits(git, this.settings, [...tips], remote));
  }

  requireHooks(dir: string): boolean {
    const git = new Git(existsSync(dir) ? dir : import.meta.dirname, this.deadline);
    if (git.try(["config", "--get", "core.hooksPath"]).status === 0) this.deny("core.hooksPath が設定されていて、検査の hook が動かない");
    else if (!isInstalled(this.common, this.settings.entries)) this.deny(`Git hook（${HOOKS.join("、")}）が入っていないか、書き換わっている。オーナーに、設置のやり直しを頼む`);
    else return true;
    return false;
  }

  gh(words: Word[], command: Command, repeated: boolean): void {
    const isApi = words.some((w, i) => w.text === "api" && !isOption(words[i - 1] ?? w));
    // 指定の値を除いた語
    const plain = words.filter((w, i) => {
      const before = words[i - 1]?.text ?? "";
      const takesValue = isApi ? /^(?:-[a-hj-zA-Z]|--[\w-]+)$/.test(before) && !/^--(?:paginate|slurp|silent|verbose|include)$/.test(before) : /^(?:-R|--repo)$/.test(before);
      return !isOption(w) && !takesValue;
    });
    if (plain[0]?.dynamic) return this.deny("gh の操作の名前が変数になっている");
    const [group, verb] = plain.map((w) => w.text);
    if (!group || GH_READ.has(group) || GH_PRIVATE.has(group) || (group !== "api" && (!verb || GH_READ.has(verb)))) return;
    if (group === "alias") return this.deny("git と gh に別名を付けない");
    if (group === "gist" || (group === "release" && verb === "upload")) return this.deny("ファイルを GitHub に直接置く操作は使わない");
    if (group === "api" && this.isApiRead(words)) return;
    if (repeated) return this.deny("GitHub に送る内容を確かめられない。xargs を使わずに書く");
    if (group === "api" && !this.checkApiPath(plain[1])) return;

    const texts: string[] = [];
    // 送る文章を集める。確かめられなければ false
    const text = (w: Word) => {
      const found = this.texts(w);
      if (found) texts.push(...found);
      else this.deny(HIDDEN);
      return !!found;
    };
    const file = (w: Word) => {
      const found = w.text === "-" ? this.standardInput(command) : [this.fileText(w)];
      if (found.length === 0 || found.includes(undefined)) this.deny(UNREAD);
      else texts.push(...(found as string[]));
      return found.length > 0 && !found.includes(undefined);
    };
    const field = (w: Word, reads: boolean) => {
      const at = /^[\w[\].-]+=@/.exec(w.text)?.[0].length;
      return reads && at ? file(rest(w, at)) : text(w);
    };

    let positions = 0;
    let afterOption = false;
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      if (!isOption(w)) {
        // 番号などの変数は通す。文章になりうるものは断る
        if (!w.dynamic) texts.push(w.text);
        else if (!afterOption && (verb === "create" || positions > 2)) return this.deny(HIDDEN);
        if (!afterOption) positions++;
        if (group === "release" && verb === "create" && !afterOption && positions > 3) return this.deny("ファイルを GitHub に直接置く操作は使わない");
        afterOption = false;
        continue;
      }
      if (startsUnknown(w.text)) return this.deny(HIDDEN);
      const long = /^--[\w-]+=/.exec(w.text)?.[0];
      if (!long && /^-[dfwesr][FbtT]/.test(w.text) && group !== "api") return this.deny("短い指定は、1 つずつ分けて書く");
      const option = long ? long.slice(0, -1) : w.text.startsWith("--") ? w.text : w.text.slice(0, 2);
      const inline = long ? rest(w, long.length) : !w.text.startsWith("--") && w.text.length > 2 ? rest(w, w.text[2] === "=" ? 3 : 2) : undefined;
      const isField = group === "api" && ["-f", "-F", "--field", "--raw-field"].includes(option);
      const isFile = !isField && (GH_FILE.has(option) || option === "-F" || (option === "-T" && verb === "create"));
      const isText = GH_TEXT.has(option) && !(option === "-d" && ["pr", "release"].includes(group)) && !(option === "-c" && group === "api");
      if (isField || isFile || isText) {
        const value = inline ?? words[++i];
        if (!value) continue;
        if (!(isField ? field(value, option !== "-f" && option !== "--raw-field") : isFile ? file(value) : text(value))) return;
        continue;
      }
      if (inline && !inline.dynamic) texts.push(inline.text);
      afterOption = !inline && (group !== "release" || GH_RELEASE_VALUES.has(option));
    }

    const isMerge = group === "pr" && verb === "merge";
    for (const t of texts) {
      for (const p of checkMessage("GitHub に送る文章", t, this.settings)) {
        // PR の本文には、Claude Code の記述があってよい。merge の文章は commit になるので、断る
        if (isMerge || p.why !== CLAUDE_MENTION) this.problems.push(p);
      }
    }
  }

  isApiRead(words: Word[]): boolean {
    const at = words.findIndex((w) => /^(?:-X|--method)/.test(w.text));
    const method = at < 0 ? undefined : words[at]!.text.replace(/^(?:-X|--method)=?/, "") || (words[at + 1]?.text ?? "");
    if (method !== undefined) return /^(?:get|head)$/i.test(method);
    const fields = words.filter((w) => /^(?:-[fF]|--(?:field|raw-field|input))/.test(w.text));
    if (fields.length === 0) return true;
    if (!words.some((w) => w.text === "graphql") || words.some((w) => /^--input/.test(w.text))) return false;
    const query = words.find((w) => /^(?:-[fF]=?|--(?:raw-)?field=)?query=/.test(w.text));
    return !!query && !query.dynamic && !/query=@/.test(query.text) && !/\bmutation\b/.test(query.text);
  }

  // ファイルや履歴を直接置く API を断る
  checkApiPath(w: Word | undefined): boolean {
    const path = (w?.text ?? "").replace(/^https?:\/\/[^/]+/, "").replace(/^\//, "");
    const resource = /^repos\/[^/]+\/[^/]+\/([^?]*)/.exec(path)?.[1] ?? "";
    if (startsUnknown(path) || startsUnknown(resource) || path.includes("$(")) this.deny("GitHub の API の場所が変数になっている");
    else if (/uploads\.github\.com/i.test(w?.text ?? "") || API_FILES.test(resource.split("/")[0]!) || API_FILES.test(resource)) this.deny("ファイルと履歴は、API で直接書かずに git push で送る");
    else return true;
    return false;
  }

  // 語が表す文章。決められなければ undefined
  texts(w: Word): string[] | undefined {
    if (!w.dynamic) return [w.text];
    if (!w.resolvable) return undefined;
    const found = w.inner.flatMap((c) => this.catTexts(c));
    return found.includes(undefined) ? undefined : [w.literal, ...(found as string[])];
  }

  catTexts(command: Command): (string | undefined)[] {
    const files = command.words.slice(1).filter((w) => !isOption(w) && w.text !== "-");
    return files.length > 0 ? files.map((w) => this.fileText(w)) : this.standardInput(command);
  }

  // コマンドに流し込まれる文章。決められない部分は undefined
  standardInput(command: Command): (string | undefined)[] {
    const own = [...command.heredocs.map((h: Heredoc) => (h.dynamic ? undefined : h.text)), ...command.inputs.map((w) => this.fileText(w))];
    if (own.length > 0 || !command.piped) return own;
    const from = command.from;
    const head = name(from?.words[0]);
    if (from && head === "cat") return this.catTexts(from);
    if (from && (head === "echo" || head === "printf")) return from.words.some((w) => w.dynamic) ? [undefined] : [from.words.slice(1).map((w) => w.text).join(" ")];
    return [undefined];
  }

  // 同じ行の後のコマンドのために、作るファイルの中身を覚える
  remember(command: Command): void {
    this.past.push(command);
    if (command.targets.length === 0) return;
    const head = name(command.words[0]);
    const parts: (string | undefined)[] =
      command.words.length === 0 || head === "cat" ? this.catTexts(command) : head === "echo" || head === "printf" ? (command.words.some((w) => w.dynamic) ? [undefined] : [command.words.slice(1).map((w) => w.text).join(" ")]) : [undefined];
    const text = parts.includes(undefined) ? undefined : parts.join("\n");
    for (const target of command.targets) {
      for (const path of this.paths(target) ?? []) {
        const before = !target.append ? "" : this.created.has(path) ? this.created.get(path) : (this.readFile(path) ?? "");
        this.created.set(path, before === undefined || text === undefined ? undefined : `${before}\n${text}`);
      }
    }
  }

  // 語が表すファイルの、実行のときの中身。決められなければ undefined
  fileText(w: Word): string | undefined {
    const found: string[] = [];
    for (const path of this.paths(w) ?? []) {
      let text: string | undefined;
      if (this.created.has(path)) text = this.created.get(path);
      else if (this.isTouched(path)) return undefined;
      else if (!existsSync(path)) continue;
      else text = this.readFile(path);
      if (text === undefined) return undefined;
      found.push(text);
    }
    return found.length > 0 ? found.join("\n") : undefined;
  }

  // 前のコマンドが、そのファイルを変えるかもしれない
  isTouched(path: string): boolean {
    const mention = new RegExp(`(?:^|[^\\w.-])${escape(basename(path))}(?:$|[^\\w-])`);
    return this.past.some((c) => {
      const head = name(c.words[0]);
      if (c.words.length === 0 || READERS.has(head) || ["cd", "git", "gh", "mkdir", "chmod"].includes(head)) return false;
      return [...c.words.map((w) => w.text), ...c.heredocs.map((h) => h.text)].some((t) => mention.test(t));
    });
  }

  // 語が表すパスの候補。決められなければ undefined
  paths(w: Word, base = this.dir): string[] | undefined {
    if (!w.text || w.text.includes("\0")) return undefined;
    let texts = [w.text];
    if (w.dynamic) {
      const changed = this.past.some((c) => [...c.assigns, ...c.words].some((x) => /^(?:TMPDIR|HOME)=/.test(x.text)));
      if (!w.folderOnly || changed) return undefined;
      const folders = [...new Set([process.env.TMPDIR, `/tmp/claude-${userInfo().uid}`, tmpdir()].filter((d) => !!d))] as string[];
      texts = folders.map((d) => w.text.replaceAll("${TMPDIR}", d.replace(/\/$/, "")).replaceAll("${HOME}", homedir()));
    }
    if (!this.dirKnown && !/^[/~]/.test(texts[0]!)) return undefined;
    return [...new Set(texts.map((t) => real(this.path(t, base))))];
  }

  path(text: string, base = this.dir): string {
    return resolve(base, text.replace(/^~(?=\/|$)/, homedir()));
  }

  readFile(text: string): string | undefined {
    if (!text || text.includes("\0") || text.length > 1024) return undefined;
    const path = this.path(text);
    try {
      const stat = statSync(path);
      if (!stat.isFile() || stat.size > 5_000_000) return undefined;
      return decode(readFileSync(path));
    } catch {
      return undefined;
    }
  }

  isGuardFile(text: string): boolean {
    const inside = relative(real(import.meta.dirname), real(this.path(text)));
    return !inside.startsWith("..") && !isAbsolute(inside);
  }

  isGuardedKey(text: string): boolean {
    return /^(?:core\.hookspath|guard\.|hook\.|include\.|includeif\.|alias\.)/i.test(text);
  }

  isHookFile(text: string): boolean {
    if (/(?:^|[/\s"'=])\.git\/(?:hooks|config|info\/grafts)(?:$|[/\s"'.])/i.test(text)) return true;
    return isInside(this.common, this.path(text)) && /^(?:hooks|config|info)(?:\/|$)/i.test(relative(real(this.common), real(this.path(text))));
  }

  isGitFolder(text: string): boolean {
    const path = real(this.path(text));
    return path === real(this.common) || (basename(path) === ".git" && this.target(dirname(path)) === this.common);
  }

  target(dir: string): string | undefined {
    return existsSync(dir) ? repositoryOf(dir)?.common : undefined;
  }

  // 公開のリポジトリの中に、許可していない文書を書かせない。設定がなくても、許可リストだけで決める
  write(file: string, before: string, after: string, whole: boolean): void {
    if (this.isHookFile(file) || basename(file) === ".git") return this.deny(HOOK_WRITE);
    const path = real(this.path(file));
    const isSettings = /^settings(?:\.\w+)?\.json$/.test(basename(path)) && basename(dirname(path)) === ".claude";
    if (isSettings && /disableAllHooks/i.test(after)) return this.deny(HOOK_WRITE);
    const inside = this.inRepository(path);
    if (inside === ".claude/settings.json" && (whole || /guard\/claude\.sh/.test(before)) && !/guard\/claude\.sh/.test(after)) return this.deny("Claude Code の検査の hook を外そうとしている");
    this.document(path);
  }

  // このリポジトリ（別の worktree を含む）の中なら、上からのパス
  inRepository(path: string): string | undefined {
    const repo = repositoryOf(dirname(path));
    return repo && real(repo.common) === real(this.common) && !isInside(repo.common, path) ? relative(real(repo.top), path) : undefined;
  }

  document(path: string): void {
    const inside = this.inRepository(path);
    if (inside === undefined) return;
    const allow = loadAllowlist(undefined, { phrases: undefined, forbidden: [], names: [], approved: undefined, entries: new Set() });
    const pinned = Object.hasOwn(allow.pinned, inside);
    const why = checkPath(inside, "100644", "", allow);
    if (why && (pinned || isDocumentPath(inside) || /文書/.test(why))) this.deny(`${why}。文書は、このリポジトリの外に書く`, inside);
  }
}

function real(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(real(parent), basename(path));
}

const isInside = (root: string, path: string) => {
  const r = relative(real(root), real(path));
  return !r.startsWith("..") && !isAbsolute(r);
};

export function checkToolUse(input: string, deadline: Deadline): Problem[] {
  const event = JSON.parse(input) as { tool_name?: string; cwd?: string; tool_input?: Record<string, unknown> };
  const args = event.tool_input ?? {};
  const inspector = new Inspector(event.cwd ?? process.cwd(), deadline);
  if (typeof args.command === "string") inspector.source(args.command);
  const file = args.file_path ?? args.notebook_path;
  const string = (v: unknown) => (typeof v === "string" ? v : "");
  if (typeof file === "string") inspector.write(file, string(args.old_string), string(args.content ?? args.new_string ?? args.new_source), typeof args.content === "string");
  return inspector.problems;
}
