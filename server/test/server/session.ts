// ログインの関数を、テストから呼びやすい形にする。D1 の失敗は、例外にする
import { type Result, Result$Error$0, Result$isOk, Result$Ok$0 } from "../../build/dev/javascript/server/gleam.mjs";
import { Option$isSome, Option$Some$0 } from "../../build/dev/javascript/gleam_stdlib/gleam/option.mjs";
import * as login from "../../build/dev/javascript/server/server/account/login.mjs";
import * as session from "../../build/dev/javascript/server/server/account/session.mjs";
import { type BatchError$, describe } from "../../build/dev/javascript/server/server/platform/d1.mjs";
import type { Database } from "../../build/dev/javascript/server/server/platform/d1.ts";
import { type Fetch, toResponse } from "../../build/dev/javascript/server/server/platform/http.ts";

export type { Fetch };
export type OAuthApp = { clientId: string; clientSecret: string; redirectUri: string };
export type App = { origin: string; clientId: string; clientSecret: string };

const toApp = ({ origin, clientId, clientSecret }: App) => login.App$App(origin, clientId, clientSecret);

function unwrap<T>(result: Result<T, BatchError$>): T {
  if (!Result$isOk(result)) throw new Error(describe(Result$Error$0(result)!));
  return Result$Ok$0(result)!;
}

export const isFromScreen = (request: Request, { origin }: Pick<App, "origin">, contentType: string): boolean =>
  login.is_from_screen(request, origin, contentType);

export const startLogin = async (request: Request, app: App): Promise<Response> =>
  toResponse(await login.start(request, toApp(app)));

export async function finishLogin(
  request: Request,
  { app, database, fetcher, now }: { app: App; database: Database; fetcher: Fetch; now: number },
): Promise<Response> {
  return toResponse(await login.finish(request, toApp(app), database, fetcher, now));
}

export async function findAccount(request: Request, database: Database, now: number): Promise<number | undefined> {
  const account = unwrap(await session.find(database, request, now));
  return Option$isSome(account) ? Option$Some$0(account) : undefined;
}

export async function logOut(request: Request, app: App, database: Database): Promise<Response> {
  return toResponse(unwrap(await login.log_out(request, toApp(app), database)));
}
