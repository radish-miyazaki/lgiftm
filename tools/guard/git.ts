// git の呼び出しをまとめる。失敗と時間切れは、すべて Stop にする。
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Stop } from "./stop.ts";

const MAX_OUTPUT = 512 * 1024 * 1024;

export class Deadline {
  readonly #end: number;
  constructor(ms: number) {
    // 環境変数では短くしかできない
    const wanted = Number(process.env.GUARD_TIME_LIMIT_MS);
    this.#end = performance.now() + (wanted > 0 ? Math.min(wanted, ms) : ms);
  }
  left(): number {
    const ms = Math.floor(this.#end - performance.now());
    if (ms <= 0) throw new Stop("検査が時間内に終わりません");
    return ms;
  }
}

// git を呼ばずに、path を含むリポジトリを探す。
export function repositoryOf(path: string): { top: string; common: string } | undefined {
  for (let dir = resolve(path); ; dir = dirname(dir)) {
    const entry = join(dir, ".git");
    if (existsSync(entry)) {
      if (lstatSync(entry).isDirectory()) return { top: dir, common: entry };
      const target = /^gitdir: (.+?)\s*$/.exec(readFileSync(entry, "utf8"))?.[1];
      if (!target) return undefined;
      const gitDir = resolve(dir, target);
      const shared = join(gitDir, "commondir");
      return { top: dir, common: existsSync(shared) ? resolve(gitDir, readFileSync(shared, "utf8").trim()) : gitDir };
    }
    if (dirname(dir) === dir) return undefined;
  }
}

export type GitObject = { oid: string; type: string; data: Buffer };

export class Git {
  readonly dir: string;
  readonly deadline: Deadline;
  constructor(dir: string, deadline: Deadline) {
    this.dir = dir;
    this.deadline = deadline;
  }

  try(args: string[], input?: string, limit = Infinity): { status: number; out: Buffer } {
    const result = spawnSync("git", ["-C", this.dir, ...args], {
      input: input ?? "",
      maxBuffer: MAX_OUTPUT,
      timeout: Math.min(this.deadline.left(), limit),
      killSignal: "SIGKILL",
      env: { ...process.env, LC_ALL: "C", GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
      stdio: ["pipe", "pipe", "ignore"],
    });
    if (result.error || result.status === null) {
      const code = (result.error as NodeJS.ErrnoException | undefined)?.code ?? "不明";
      throw new Stop(code === "ETIMEDOUT" ? "検査が時間内に終わりません" : `git を実行できません（${code}）`);
    }
    return { status: result.status, out: result.stdout };
  }

  run(args: string[], input?: string): Buffer {
    const { status, out } = this.try(args, input);
    if (status !== 0) throw new Stop(`git ${args[0]} が失敗しました（終了コード ${status}）`);
    return out;
  }

  line(args: string[]): string {
    return this.run(args).toString("utf8").replace(/\n$/, "");
  }

  commonDir(): string {
    return this.line(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  }

  // 名前を順に引く。ないものは undefined。
  objects(names: string[]): (GitObject | undefined)[] {
    if (names.length === 0) return [];
    if (names.some((n) => n.includes("\n"))) throw new Stop("オブジェクトの名前が正しくありません");
    const out = this.run(["cat-file", "--batch"], names.join("\n") + "\n");
    let at = 0;
    return names.map(() => {
      const end = out.indexOf(10, at);
      if (end < 0) throw new Stop("git の出力を読めません");
      const header = out.toString("utf8", at, end);
      at = end + 1;
      const m = /^([0-9a-f]{40,64}) (blob|tree|commit|tag) (\d+)$/.exec(header);
      if (!m) {
        if (header.endsWith(" missing")) return undefined;
        throw new Stop("git の出力を読めません");
      }
      const size = Number(m[3]);
      const data = out.subarray(at, at + size);
      if (data.length !== size) throw new Stop("git の出力を読めません");
      at += size + 1;
      return { oid: m[1]!, type: m[2]!, data };
    });
  }

  refuseGrafts(): void {
    if (existsSync(`${this.commonDir()}/info/grafts`)) throw new Stop("履歴の付け替え（grafts）があるので、commit を数えられません");
  }
}
