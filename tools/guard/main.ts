// 文書などが公開のリポジトリに入るのを止める検査。
//
//   node tools/guard/main.ts install <手元の資料のフォルダ>   Git hook と設定を置き、検査と許可リストを承認する
//   node tools/guard/main.ts approve                          変えた検査と許可リストを承認する
//   node tools/guard/main.ts ci <基点> <先端>                 CI で、範囲の commit を調べる
//   node tools/guard/main.ts claude                           Claude Code の PreToolUse hook
//
// Git hook からは、hook の名前で呼ばれる。
import { openSync, readFileSync, readSync, writeSync } from "node:fs";
import { checkToolUse } from "./claude.ts";
import { checkCommits, checkPush, checkStaged } from "./commits.ts";
import { Deadline, Git } from "./git.ts";
import { approve, install, readAllowlist } from "./install.ts";
import { checkMessage, decode, type Problem, readSettings, type Settings } from "./rules.ts";
import { Stop } from "./stop.ts";

const SECOND = 1000;
const MAX_SHOWN = 20;
const [mode = "", ...args] = process.argv.slice(2);
// Claude Code の hook では、終了コード 2 だけが必ず止める
const FAILED = mode === "claude" ? 2 : 1;

const stdin = () => readFileSync(0, "utf8");

// 設置と承認は、端末の前の人に確かめてから行う。
function confirm(): void {
  let tty: number;
  try {
    tty = openSync("/dev/tty", "r+");
  } catch {
    throw new Stop("設置と承認は、オーナーが端末で行ってください");
  }
  writeSync(tty, `許可リスト:\n${readAllowlist()}\nこの許可リストと、いまの tools/guard の検査を承認しますか（yes と入力）: `);
  const answer = Buffer.alloc(64);
  const size = readSync(tty, answer);
  if (answer.toString("utf8", 0, size).trim() !== "yes") throw new Stop("承認しませんでした");
}

// エディタを使った commit のメッセージから、Git が捨てる部分を除く。
function editedMessage(text: string): string {
  if (process.env.GIT_EDITOR === ":") return text;
  return text.replace(/^# -+ >8 -+\n[^]*/m, "").replace(/^#.*$/gm, "");
}

const here = (seconds: number) => new Git(process.cwd(), new Deadline(seconds * SECOND));

function run(): Problem[] {
  switch (mode) {
    case "pre-commit":
    case "pre-merge-commit":
    case "pre-applypatch": {
      const git = here(60);
      return checkStaged(git, readSettings(git), mode === "pre-merge-commit");
    }
    case "commit-msg":
    case "applypatch-msg": {
      const text = decode(readFileSync(args[0]!));
      return text === undefined ? [{ where: "commit メッセージ", why: "UTF-8 ではない" }] : checkMessage("commit メッセージ", editedMessage(text), readSettings(here(60)));
    }
    case "pre-push": {
      const git = here(600);
      return checkPush(git, readSettings(git), args[1]!, stdin());
    }
    case "claude":
      return checkToolUse(stdin(), new Deadline(20 * SECOND));
    case "ci": {
      const git = here(600);
      const [base, tip] = args.map((a) => git.line(["rev-parse", "--verify", `${a}^{commit}`]));
      if (!base || !tip) throw new Stop("基点と先端を指定してください");
      const settings: Settings = { phrases: undefined, forbidden: [], names: [], approved: undefined, entries: new Set() };
      console.log("手元の資料との文章の照合: していません（CI には資料がありません）");
      console.log("許可リストの承認の確認: していません");
      return checkCommits(git, settings, [tip], [base], { missing: false });
    }
    case "install": {
      if (!args[0]) throw new Stop("手元の資料のフォルダを指定してください");
      const git = here(60);
      confirm();
      const skipped = install(git, args[0]);
      approve(git);
      console.log(`Git hook を置き、検査と許可リストを承認しました。\n文章の照合に使わない資料: ${skipped.length} 件${skipped.map((s) => `\n  ${s}`).join("")}`);
      return [];
    }
    case "approve":
      confirm();
      approve(here(60));
      console.log("検査と許可リストを承認しました。");
      return [];
    default:
      throw new Stop(`知らない呼び出し方です（${mode}）`);
  }
}

try {
  const problems = run();
  if (problems.length > 0) {
    const lines = problems.slice(0, MAX_SHOWN).map((p) => `  ${p.where}: ${p.why}`);
    if (problems.length > MAX_SHOWN) lines.push(`  ほか ${problems.length - MAX_SHOWN} 件`);
    console.error(`guard: 止めました（${problems.length} 件）\n${lines.join("\n")}`);
    process.exitCode = FAILED;
  }
} catch (error) {
  console.error(`guard: 検査を終えられないので、止めました: ${error instanceof Stop ? error.message : `予期しないエラー（${[(error as Error)?.name, (error as NodeJS.ErrnoException)?.code, (error as NodeJS.ErrnoException)?.path].filter(Boolean).join("、")}）`}`);
  // Claude Code の hook では、予期しないエラーを入口（claude.sh）が判断する
  process.exitCode = mode === "claude" && !(error instanceof Stop) ? 3 : FAILED;
}
