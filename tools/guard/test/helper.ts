import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";

export const GUARD = join(import.meta.dirname, "..");
// 架空の資料。実在の文書とは関係がない
export const STORY = "灯台守のポチは、毎朝五時に起きて、レンズを三回みがいてから、港の猫たちに天気を知らせます。";
export const STORY_EN = "The lighthouse dog polishes the great lens three times before breakfast and then tells every harbour cat about the weather.";

export type Result = { code: number; text: string };

export function run(cwd: string, command: string, args: string[], options: { input?: string; env?: Record<string, string> } = {}): Result {
  const env: Record<string, string | undefined> = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...options.env };
  delete env.GIT_CONFIG_PARAMETERS;
  const r = spawnSync(command, args, { cwd, input: options.input ?? "", encoding: "utf8", env });
  return { code: r.status ?? -1, text: `${r.stdout}${r.stderr}${r.error?.message ?? ""}` };
}

const roots: string[] = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

export function tempDir(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "guard-test-")));
  roots.push(root);
  return root;
}

export class Repo {
  readonly root = tempDir();
  readonly dir = join(this.root, "work");
  readonly remote = join(this.root, "remote.git");
  readonly papers = join(this.root, "papers-for-test");

  // 検査を入れ、最初の commit を仮のリモートに送った状態を作る
  constructor() {
    mkdirSync(join(this.papers, "sub"), { recursive: true });
    writeFileSync(join(this.papers, "TALE.md"), `# むかし話\n\n${STORY}\n`);
    writeFileSync(join(this.papers, "sub", "story.txt"), `${STORY_EN}\n`);
    run(this.root, "git", ["init", "-q", "--bare", "-b", "main", this.remote]);
    run(this.root, "git", ["init", "-q", "-b", "main", this.dir]);
    for (const [k, v] of [["user.name", "tester"], ["user.email", "tester@example.invalid"], ["commit.gpgsign", "false"], ["tag.gpgsign", "false"]]) this.ok("config", k!, v!);
    this.ok("remote", "add", "origin", this.remote);
    this.write("README.md", "# sample\n");
    const pinned = run(this.dir, "git", ["hash-object", "README.md"]).text.trim();
    for (const f of readdirSync(GUARD)) if (statSync(join(GUARD, f)).isFile()) cpSync(join(GUARD, f), join(this.dir, "tools/guard", f));
    this.write("tools/guard/allowlist.json", JSON.stringify({ pinned: { "README.md": pinned }, extensions: ["ts", "css"], files: [".gitignore", "package.json", ".github/workflows/*.yml", ".claude/settings.json", "tools/guard/allowlist.json", "tools/guard/claude.sh", "tools/guard/entry.sh"] }));
    this.ok("add", "-A");
    this.ok("commit", "-qm", "最初の commit");
    this.ok("push", "-q", "origin", "main");
    const installed = this.install();
    assert.equal(installed.code, 0, installed.text);
  }

  write(path: string, data: string | Buffer): void {
    mkdirSync(dirname(join(this.dir, path)), { recursive: true });
    writeFileSync(join(this.dir, path), data);
  }

  git(...args: string[]): Result {
    return run(this.dir, "git", args);
  }

  ok(...args: string[]): string {
    const r = this.git(...args);
    assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.text}`);
    return r.text.trim();
  }

  guard(...args: string[]): Result {
    return run(this.dir, "node", ["tools/guard/main.ts", ...args]);
  }

  // 端末での確認を除いた、設置と承認
  install(): Result {
    return this.call(`install(git, ${JSON.stringify(this.papers)}); approve(git);`);
  }

  approve(): Result {
    return this.call("approve(git);");
  }

  call(code: string): Result {
    const lines = ['import { Deadline, Git } from "./tools/guard/git.ts";', 'import { approve, install } from "./tools/guard/install.ts";', "const git = new Git(process.cwd(), new Deadline(60_000));", code];
    return run(this.dir, "node", ["--input-type=module", "-e", lines.join("\n")]);
  }

  // hook を通さずに commit を作る
  sneak(path: string, data: string | Buffer, message = "変更"): void {
    this.write(path, data);
    this.ok("add", "-f", path);
    this.ok("commit", "-q", "--no-verify", "-m", message);
  }

  reset(): void {
    this.git("merge", "--abort");
    this.ok("checkout", "-qf", "main");
    this.ok("reset", "-q", "--hard", "origin/main");
    this.ok("clean", "-qfdx");
  }

  claude(command: string, cwd = this.dir): Result {
    return this.event({ tool_name: "Bash", cwd, tool_input: { command } });
  }

  event(event: unknown, env?: Record<string, string>): Result {
    return run(this.dir, "sh", [join(this.dir, "tools/guard/claude.sh")], { input: JSON.stringify(event), ...(env ? { env } : {}) });
  }
}

export function stopped(r: Result, why: string | RegExp, code?: number): void {
  assert.notEqual(r.code, 0, `止まらなかった: ${r.text}`);
  if (code !== undefined) assert.equal(r.code, code, r.text);
  assert.match(r.text, typeof why === "string" ? new RegExp(why) : why);
}

export function passed(r: Result): void {
  assert.equal(r.code, 0, `止まった: ${r.text}`);
}

export const staged = () => {
  const repo = new Repo();
  repo.write("a.ts", "export {};\n");
  repo.ok("add", "a.ts");
  return repo;
};
export const commit = (repo: Repo, env?: Record<string, string>) => run(repo.dir, "git", ["commit", "-qm", "変更"], env ? { env } : {});
export const push = (repo: Repo, env?: Record<string, string>) => run(repo.dir, "git", ["push", "-q", "origin", "HEAD:topic"], env ? { env } : {});
const event = (repo: Repo, command: string, env?: Record<string, string>) => repo.event({ tool_name: "Bash", cwd: repo.dir, tool_input: { command } }, env);
// git と gh は止まり、ほかの操作は通る
export const onlyGit = (repo: Repo, why: string, env?: Record<string, string>) => {
  for (const c of ["git commit -m x", "git push origin HEAD:topic", "gh pr create --title x --body y", "ls\ngit push"]) stopped(event(repo, c, env), why, 2);
  for (const c of ["ls -la", "node --version", "sed -n 1p a.ts"]) passed(event(repo, c, env));
  passed(repo.event({ tool_name: "Edit", cwd: repo.dir, tool_input: { file_path: join(repo.dir, "a.ts") } }, env));
};
export const all = (repo: Repo, why: string, env?: Record<string, string>) => {
  stopped(commit(repo, env), why);
  repo.ok("commit", "-q", "--no-verify", "-m", "変更");
  stopped(push(repo, env), why);
  onlyGit(repo, why, env);
};
