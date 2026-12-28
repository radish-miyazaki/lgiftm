// GitHub の OAuth App でのログイン。token は、アカウントの ID を読むためだけに使い、保存もログへの記録もしない。
import { Result$Error$0, Result$isOk, Result$Ok$0 } from "../gleam.mjs";
import { parse_id, parse_token } from "./account.mjs";

export type OAuthApp = { clientId: string; clientSecret: string; redirectUri: string };
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 10_000;

// 求める権限（scope）は付けない
export function toAuthorizeUrl(
  { clientId, redirectUri }: OAuthApp,
  { state, challenge }: { state: string; challenge: string },
): string {
  const url = new URL("https://github.com/login/oauth/authorize");
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.href;
}

async function send(fetcher: Fetch, url: string, init: RequestInit): Promise<{ status: number; body: string }> {
  const response = await fetcher(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  return { status: response.status, body: await response.text() };
}

// code を token に換え、アカウントの ID を読む。GitHub が断るか、応答の形が違えば undefined を返し、
// 接続できなければ例外を投げる。応答の本文には token があるので、ログに書かない
export async function fetchAccountId(
  fetcher: Fetch,
  { clientId, clientSecret, redirectUri }: OAuthApp,
  { code, verifier }: { code: string; verifier: string },
): Promise<number | undefined> {
  const exchanged = await send(fetcher, "https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  const token = parse_token(exchanged.body);
  if (!Result$isOk(token)) {
    console.error("GitHub の応答から token を読めない", exchanged.status, Result$Error$0(token));
    return undefined;
  }

  const user = await send(fetcher, "https://api.github.com/user", {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${Result$Ok$0(token)}`,
      "user-agent": "LGifTM",
      "x-github-api-version": "2026-03-10",
    },
  });
  const id = parse_id(user.body);
  if (Result$isOk(id)) return Result$Ok$0(id);
  console.error("GitHub の応答からアカウントの ID を読めない", user.status, Result$Error$0(id));
  return undefined;
}
