#!/bin/sh
# Claude Code の PreToolUse hook の入口。
# 検査を呼べないか、返ってこないときは、git と gh に触れるコマンドだけを止める。
unset NODE_OPTIONS
input=$(cat)
script="$(dirname "$0")/main.ts"
limit=${GUARD_ENTRY_LIMIT:-25}
[ "$limit" -le 25 ] 2>/dev/null || limit=25

output=$(
  printf '%s' "$input" | node "$script" claude 2>&1 &
  check=$!
  (
    passed=0
    while [ "$passed" -lt "$limit" ] && kill -0 "$check"; do
      sleep 1
      passed=$((passed + 1))
    done
    kill -9 "$check"
  ) >/dev/null 2>&1 &
  watch=$!
  wait "$check"
  code=$?
  kill "$watch" 2>/dev/null
  wait "$watch" 2>/dev/null
  exit $code
) 2>/dev/null
code=$?

[ $code -eq 0 ] && exit 0
if [ $code -eq 2 ]; then
  printf '%s\n' "$output" >&2
  exit 2
fi
command=
if ! printf '%s' "$input" | grep -Eq '"tool_name" *: *"(Edit|Write|NotebookEdit)"'; then
  command=$(printf '%s' "$input" | grep -Eo '"command" *: *"([^"\\]|\\.)*"') || command=$input
fi
if printf '%s' "$command" | sed 's/\\[nrtbf]/ /g' | grep -Eiq '(^|[^a-z])(git|gh)([^a-z]|$)'; then
  printf 'guard: 検査を呼べないので、git と gh の操作を止めました（終了コード %s）\n%s\n' "$code" "$output" | head -20 >&2
  exit 2
fi
echo "guard: 検査を呼べませんでした。git と gh の操作は止まります" >&2
exit 0
