// 発行を始めてから終えるまでを、自分を呼ばずに、1 つの実行で順に動かす。
import {
  type Result,
  Result$Error,
  Result$Error$0,
  Result$isOk,
  Result$Ok,
  Result$Ok$0,
} from "../../../build/dev/javascript/server/gleam.mjs";
import type { ImageId$ } from "../../../build/dev/javascript/core/core/image_id.mjs";
import {
  Reservation$isPrepared,
  Reservation$Prepared$id,
} from "../../../build/dev/javascript/server/server/image/publication.mjs";
import {
  type Draft$,
  finish,
  type PublishError$,
  request,
  Run$Run,
  start,
} from "../../../build/dev/javascript/server/server/image/publish.mjs";
import type { Database } from "../../../build/dev/javascript/server/server/platform/d1.ts";

export async function publish(
  database: Database,
  draft: Draft$,
  store: Parameters<typeof finish>[2],
  now: () => number,
): Promise<Result<ImageId$, PublishError$>> {
  const runId = crypto.randomUUID();
  const started = await start(database, request(draft), runId, now);
  if (!Result$isOk(started)) return Result$Error(Result$Error$0(started)!);
  const reservation = Result$Ok$0(started)!;
  const id = Reservation$Prepared$id(reservation);
  if (!Reservation$isPrepared(reservation)) return Result$Ok(id);
  const finished = await finish(database, Run$Run(id, runId, request(draft)), store, now);
  return Result$isOk(finished) ? Result$Ok(id) : Result$Error(Result$Error$0(finished)!);
}
