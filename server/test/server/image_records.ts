// 画像の記録の関数を、テストから呼びやすい形にする。D1 の失敗は、例外にする
import { type ImageId$, parse } from "../../build/dev/javascript/core/core/image_id.mjs";
import {
  type Result,
  Result$Error,
  Result$Error$0,
  Result$isOk,
  Result$Ok$0,
} from "../../build/dev/javascript/server/gleam.mjs";
import {
  CompletionError$CompletionFailed$error,
  CompletionError$isCompletionFailed,
  type Reservation$,
  type ReservationError$,
  ReservationError$isReservationFailed,
  ReservationError$ReservationFailed$error,
  type RunError$,
  RunError$isRunFailed,
  RunError$RunFailed$error,
} from "../../build/dev/javascript/server/server/image/publication.mjs";
import * as record from "../../build/dev/javascript/server/server/image/record.mjs";
import type { Database } from "../../build/dev/javascript/server/server/platform/d1.ts";
import { listOf } from "./platform/list.ts";
import { unwrap } from "./result.ts";

// テストでは、画像の ID を a のような短い名前で書く。z を足して 26 文字にし、読むときに外す
export const toRowId = (name: string): string => name.padEnd(26, "z");
export const toName = (rowId: string): string => rowId.replace(/z+$/, "");

function toId(name: string): ImageId$ {
  const id = parse(toRowId(name));
  if (!Result$isOk(id)) throw new Error(`画像の ID にできない: ${name}`);
  return Result$Ok$0(id)!;
}

export type Request = { id: string; accountId: number; requestKey: string; phrase: string; bytes: number; now: number };

export async function reserve(
  database: Database,
  { id, accountId, requestKey, phrase, bytes, now }: Request,
): Promise<Result<Reservation$, ReservationError$>> {
  const request = record.Request$Request(accountId, requestKey, phrase, bytes);
  const result = await record.reserve(database, toId(id), request, now);
  const error = Result$isOk(result) ? undefined : Result$Error$0(result)!;
  if (error && ReservationError$isReservationFailed(error)) {
    return unwrap(Result$Error(ReservationError$ReservationFailed$error(error)));
  }
  return result;
}

export async function startRun(
  database: Database,
  { id, runId, now }: { id: string; runId: string; now: number },
): Promise<Result<undefined, RunError$>> {
  const result = await record.start_run(database, toId(id), runId, now);
  const error = Result$isOk(result) ? undefined : Result$Error$0(result)!;
  if (error && RunError$isRunFailed(error)) return unwrap(Result$Error(RunError$RunFailed$error(error)));
  return result;
}

export const endRun = async (database: Database, { id, runId }: { id: string; runId: string }): Promise<undefined> =>
  unwrap(await record.end_run(database, toId(id), runId));

type Published = { id: string; runId: string; width: number; height: number; frameCount: number; now: number };

// 公開中にできたか
export async function publish(
  database: Database,
  { id, runId, width, height, frameCount, now }: Published,
): Promise<boolean> {
  const result = await record.publish(database, toId(id), runId, width, height, frameCount, now);
  const error = Result$isOk(result) ? undefined : Result$Error$0(result)!;
  if (error && CompletionError$isCompletionFailed(error)) {
    return unwrap(Result$Error(CompletionError$CompletionFailed$error(error)));
  }
  return error === undefined;
}

export const reject = async (
  database: Database,
  { id, runId, now }: { id: string; runId: string; now: number },
): Promise<undefined> => unwrap(await record.reject(database, toId(id), runId, now));

export const startDeleting = async (
  database: Database,
  { id, accountId, now }: { id: string; accountId: number; now: number },
): Promise<boolean> => unwrap(await record.start_deleting(database, toId(id), accountId, now));

// 消した行の数
export const finishDeleting = async (
  database: Database,
  { ids, now }: { ids: string[]; now: number },
): Promise<number> => unwrap(await record.finish_deleting(database, listOf(...ids.map(toId)), now));
