import { join } from "node:path";
import { describe, test } from "node:test";
import { claudeSetup } from "./claude-setup.ts";
import { STORY, stopped } from "./helper.ts";

const { repo, body, script } = claudeSetup();

describe("実行の前に断る", () => {
  const denied: [string, string][] = [
    ["git commit --no-verify -m x", "飛ばす"],
    ["git commit --no-veri -m x", "飛ばす"],
    ["git commit -n -m x", "飛ばす"],
    ["git commit -anm x", "飛ばす"],
    ["rtk git commit --no-verify -m x", "飛ばす"],
    ["rtk proxy git commit --no-verify -m x", "飛ばす"],
    ["/usr/bin/git commit --no-verify -m x", "飛ばす"],
    ["git -C . commit --no-verify -m x", "飛ばす"],
    ["FOO=1 git commit --no-verify -m x", "飛ばす"],
    ["env FOO=1 git commit --no-verify -m x", "飛ばす"],
    ["sh -c 'git commit --no-verify -m x'", "飛ばす"],
    ['bash -lc "cd . && git push --no-verify"', "飛ばす"],
    ["eval 'git push --no-verify'", "飛ばす"],
    ["git status && git push --no-verify origin HEAD", "飛ばす"],
    ["echo $(git push --no-verify)", "飛ばす"],
    ["git commit --no-'verify' -m x", "飛ばす"],
    ["git quick -m x", "飛ばす"],
    ["git shellquick", "飛ばす"],
    ["git merge --no-verify topic", "飛ばす"],
    ["xargs git push --no-verify", "飛ばす"],
    [script, "飛ばす"],
    [`sh ${script}`, "飛ばす"],
    ["sh <<'EOF'\ngit push --no-verify\nEOF", "飛ばす"],
    ["echo 'git push --no-verify' | sh", "飛ばす"],
    ["python3 -c \"import subprocess; subprocess.run(['git','push','--no-verify'])\"", "検査を通らず"],
    ["g=git; $g push --no-verify", "変数"],
    ["git push origin $X", "変数"],
    ["git -c core.hooksPath=/dev/null commit -m x", "設定を変えよう"],
    ["git -c core.hookspath=/dev/null push", "設定を変えよう"],
    ["git config core.hooksPath /tmp", "設定を変えよう"],
    ["git config --file .git/config guard.phrases /tmp", "設定"],
    ["GIT_CONFIG_COUNT=1 git commit -m x", "環境変数"],
    ["export GIT_CONFIG_GLOBAL=/tmp/x", "環境変数"],
    ["git send-pack origin HEAD", "git push で"],
    ["cp /dev/null .git/hooks/pre-push", "書き換えよう"],
    ["echo > .git/hooks/pre-push", "書き換えよう"],
    ["chmod -x .git/hooks/pre-commit", "書き換えよう"],
    ["sed -i '' s/a/b/ .git/config", "書き換えよう"],
    ["node tools/guard/main.ts approve", "オーナー"],
    [`git commit -m '${STORY}'`, "同じ文章"],
    [`git commit -F ${body}`, "同じ文章"],
    [`gh pr create --title x --body '${STORY}'`, "同じ文章"],
    [`gh pr create --title x --body-file ${body}`, "同じ文章"],
    [`gh pr edit 1 --body "$(cat ${body})"`, "同じ文章"],
    [`gh pr create --title x --body "$(cat <<'EOF'\n${STORY}\nEOF\n)"`, "同じ文章"],
    [`cat ${body} | gh pr comment 1 --body-file -`, "同じ文章"],
    [`gh api repos/a/b/issues -f body='${STORY}'`, "同じ文章"],
    ['gh pr create --title x --body "$BODY"', "変数"],
    ["gh gist create a.ts", "直接置く"],
    ["git commit -m 'x", "読み取れない"],
  ];
  for (const [command, why] of denied) test(command.replace(STORY, "（資料の文章）").replaceAll(repo.root, ""), () => stopped(repo.claude(command), why, 2));

});
