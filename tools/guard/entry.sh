#!/bin/sh
# 共有の Git hook の入口。検査を呼べないときと、検査が承認されたものでないときは止める。
unset NODE_OPTIONS
stop() {
  echo "guard: $1" >&2
  exit 1
}
top=$(git rev-parse --show-toplevel) && common=$(git rev-parse --path-format=absolute --git-common-dir) || exit 1
script="$top/tools/guard/main.ts"
[ -f "$script" ] || stop "この branch には検査のスクリプトがないので、止めました。main を取り込んでから、やり直してください"

# rules.ts の codeHash と同じ計算
code=$(
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX
  LC_ALL=C
  export LC_ALL
  cd "$top/tools/guard" || exit 1
  set --
  for f in *; do [ -f "$f" ] && set -- "$@" "$f"; done
  { printf '%s\n' "$@" && git hash-object --no-filters -- "$@"; } | git hash-object --stdin
) || stop "検査のスクリプトを読めないので、止めました"
git config --file "$common/config" --get guard.phrases >/dev/null ||
  stop "検査の設定がありません。オーナーが、端末で node tools/guard/main.ts install <手元の資料のフォルダ> を実行してください"
git config --file "$common/config" --get-all guard.code | grep -qx "$code" ||
  stop "検査のスクリプトが、承認されたものと違います。オーナーが、端末で node tools/guard/main.ts approve を実行してください"

node "$script" "$(basename "$0")" "$@" || exit 1
