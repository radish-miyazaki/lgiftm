// ログイン、ログアウトと、要求を送ったアカウントの確認。Cookie の値はブラウザだけが持ち、D1 にはそのハッシュを置く。
// now はどれも、1970 年からの秒数（UTC）
import { type Result, Result$Error, Result$Error$0, Result$isOk, Result$Ok, Result$Ok$0 } from "../gleam.mjs";
import type { Database } from "./database.ts";
import { type Fetch, fetchAccountId, type OAuthApp, toAuthorizeUrl } from "./github.ts";
import {
  Callback$Callback,
  check_callback,
  destination,
  type LoginError$,
  LoginError$Failed,
  LoginError$isNotStarted,
  LoginError$isRefused,
  LoginError$NotInvited,
  LoginError$Refused$reason,
} from "./login.mjs";
import { endSession, findSession, startSession } from "./session_records.ts";

// __Host- を付けると、ほかのホストからは書き換えられない
const SESSION = "__Host-session";
const LOGIN = "__Host-login";
const SESSION_SECONDS = 14 * 24 * 60 * 60;
const LOGIN_SECONDS = 10 * 60;
// ログに書く、GitHub が断った理由の長さ
const MAX_REASON_LENGTH = 100;
const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

export type App = {
  // 画面の URL の、スキームとホスト名
  origin: string;
  clientId: string;
  clientSecret: string;
};

const toOAuthApp = ({ origin, clientId, clientSecret }: App): OAuthApp => ({
  clientId,
  clientSecret,
  redirectUri: `${origin}/api/auth/callback`,
});

// PKCE の決まりに合わせ、base64url にする
const encode = (bytes: Uint8Array) => bytes.toBase64({ alphabet: "base64url", omitPadding: true });
const createSecret = () => encode(crypto.getRandomValues(new Uint8Array(32)));
const hash = async (value: string) =>
  encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));

const toCookie = (name: string, value: string, seconds: number) =>
  `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`;
const clearCookie = (name: string) => toCookie(name, "", 0);

// なければ、空の文字列を返す
function readCookie(request: Request, name: string): string {
  const prefix = `${name}=`;
  const cookies = (request.headers.get("cookie") ?? "").split("; ");
  return cookies.find((cookie) => cookie.startsWith(prefix))?.slice(prefix.length) ?? "";
}

function respond(status: number, cookies: string[], location?: string): Response {
  const headers = new Headers({ ...HEADERS, ...(location && { location }) });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status, headers });
}

// 画面のスクリプトが送った要求かを確かめる。データを変える処理の前に、必ず呼ぶ
export function isFromScreen(request: Request, app: Pick<App, "origin">, contentType: string): boolean {
  return request.headers.get("origin") === app.origin && request.headers.get("content-type") === contentType;
}

// 次に開く GitHub の URL を返す。本人の知らないうちに、ほかのサイトがログインを始められないように、画面からの要求だけを受ける
export async function startLogin(request: Request, app: App): Promise<Response> {
  if (!isFromScreen(request, app, "application/json")) return respond(403, []);
  const state = createSecret();
  const verifier = createSecret();
  const url = toAuthorizeUrl(toOAuthApp(app), { state, challenge: await hash(verifier) });
  const headers = { ...HEADERS, "set-cookie": toCookie(LOGIN, `${state}.${verifier}`, LOGIN_SECONDS) };
  return Response.json({ url }, { headers });
}

type Context = { app: App; database: Database; fetcher: Fetch; now: number };

// GitHub から戻った要求を確かめ、セッションを作る。結果によらず、画面に移る
export async function finishLogin(request: Request, context: Context): Promise<Response> {
  const session = createSecret();
  const result = await logIn(request, context, session);
  const error = Result$isOk(result) ? undefined : Result$Error$0(result);
  // ほかで始めたログインから戻ったときは、このブラウザで進めているログインを残す
  const cookies = error && LoginError$isNotStarted(error) ? [] : [clearCookie(LOGIN)];
  if (Result$isOk(result)) cookies.push(toCookie(SESSION, session, SESSION_SECONDS));
  return respond(302, cookies, context.app.origin + destination(result));
}

async function logIn(
  request: Request,
  { app, database, fetcher, now }: Context,
  session: string,
): Promise<Result<undefined, LoginError$>> {
  const [startedState = "", verifier = ""] = readCookie(request, LOGIN).split(".");
  const parameters = new URL(request.url).searchParams;
  const read = (name: string) => parameters.get(name) ?? "";
  const checked = check_callback(Callback$Callback(read("state"), read("code"), read("error")), startedState);
  const code = Result$isOk(checked) ? Result$Ok$0(checked) : undefined;
  if (code === undefined) {
    const error = Result$Error$0(checked) ?? LoginError$Failed();
    if (LoginError$isRefused(error)) {
      const reason = LoginError$Refused$reason(error).slice(0, MAX_REASON_LENGTH);
      console.error("GitHub が、ログインを断って戻した", reason);
    }
    return Result$Error(error);
  }

  try {
    const accountId = await fetchAccountId(fetcher, toOAuthApp(app), { code, verifier });
    if (accountId === undefined) return Result$Error(LoginError$Failed());
    const isStarted = await startSession(
      database,
      { hash: await hash(session), accountId, expiresAt: now + SESSION_SECONDS },
      { previousHash: await hash(readCookie(request, SESSION)), now },
    );
    return isStarted ? Result$Ok(undefined) : Result$Error(LoginError$NotInvited());
  } catch (error) {
    // stack には内部のパスが入るので、ログに書かない
    console.error("ログインできない", String(error));
    return Result$Error(LoginError$Failed());
  }
}

// ログインしているアカウントの ID を返す。D1 が失敗したら、例外を投げる
export async function findAccount(request: Request, database: Database, now: number): Promise<number | undefined> {
  const session = readCookie(request, SESSION);
  return session === "" ? undefined : await findSession(database, { hash: await hash(session), now });
}

// D1 が失敗したら、例外を投げる
export async function logOut(request: Request, app: Pick<App, "origin">, database: Database): Promise<Response> {
  if (!isFromScreen(request, app, "application/json")) return respond(403, []);
  await endSession(database, await hash(readCookie(request, SESSION)));
  return respond(204, [clearCookie(SESSION)]);
}
