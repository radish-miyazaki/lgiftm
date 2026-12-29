import { type Result, Result$Error$0, Result$isOk, Result$Ok$0 } from "../../build/dev/javascript/server/gleam.mjs";
import { type BatchError$, describe } from "../../build/dev/javascript/server/server/platform/d1.mjs";

// D1 の失敗を、例外にする
export function unwrap<T>(result: Result<T, BatchError$>): T {
  if (!Result$isOk(result)) throw new Error(describe(Result$Error$0(result)!));
  return Result$Ok$0(result)!;
}
