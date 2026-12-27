import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Repo, STORY } from "./helper.ts";

// Claude Code の hook の試験で使う、リポジトリとファイル
export function claudeSetup() {
  const repo = new Repo();
  const body = join(repo.root, "body.txt");
  const good = join(repo.root, "good.txt");
  const script = join(repo.root, "run.sh");
  writeFileSync(body, STORY);
  writeFileSync(good, "動きの計算を足した。\n");
  writeFileSync(script, "#!/bin/sh\ngit commit --no-verify -m x\n");
  writeFileSync(join(repo.root, "rules.mk"), "up:\n\tgit push --no-verify\n");
  repo.write("package.json", JSON.stringify({ scripts: { up: "git commit -nm x" } }));
  repo.ok("config", "alias.quick", "commit --no-verify");
  repo.ok("config", "alias.shellquick", "!git push --no-verify");
  return { repo, body, good, script };
}
