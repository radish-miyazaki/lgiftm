// GitHub の代わりに、code の発行、token との交換、ID の読み取りをする。
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Fetch } from "../../build/dev/javascript/server/server/platform/http.ts";

type OAuthApp = { clientId: string; clientSecret: string; redirectUri: string };
type Grant = { accountId: number; challenge: string };

export class FakeGitHub {
  readonly app: OAuthApp;
  readonly tokens = new Map<string, number>();
  // token の応答に足す項目
  tokenFields: Record<string, unknown> = {};
  // 値があれば、その URL への応答を差し替える
  replies = new Map<string, () => Response>();
  requests = 0;
  readonly #grants = new Map<string, Grant>();

  constructor(app: OAuthApp) {
    this.app = app;
  }

  // 本人が許可したときに、ブラウザが戻る URL を返す
  authorize(location: string, accountId: number): URL {
    const url = new URL(location);
    assert.equal(url.origin + url.pathname, "https://github.com/login/oauth/authorize");
    const { state, code_challenge: challenge, ...rest } = Object.fromEntries(url.searchParams);
    assert.deepEqual(rest, {
      client_id: this.app.clientId,
      redirect_uri: this.app.redirectUri,
      code_challenge_method: "S256",
    });
    assert.ok(state && challenge?.length === 43);
    const code = randomUUID();
    this.#grants.set(code, { accountId, challenge });
    return this.#callback({ code, state });
  }

  // 本人が取り消したときに、ブラウザが戻る URL を返す
  deny(location: string): URL {
    const state = new URL(location).searchParams.get("state") ?? "";
    return this.#callback({ error: "access_denied", error_description: "The user has denied access.", state });
  }

  #callback(parameters: Record<string, string>): URL {
    return new URL(`${this.app.redirectUri}?${new URLSearchParams(parameters)}`);
  }

  fetch: Fetch = async (url, init) => {
    this.requests++;
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal);
    const request = new Request(url, init);
    const reply = this.replies.get(url);
    if (reply) return reply();
    if (url === "https://github.com/login/oauth/access_token") return this.#exchange(request);
    if (url === "https://api.github.com/user") return this.#readUser(request);
    return assert.fail(`知らない URL: ${url}`);
  };

  async #exchange(request: Request): Promise<Response> {
    assert.equal(request.method, "POST");
    assert.equal(request.headers.get("accept"), "application/json");
    const {
      code = "",
      code_verifier: verifier = "",
      ...rest
    } = Object.fromEntries(new URLSearchParams(await request.text()));
    assert.deepEqual(rest, {
      client_id: this.app.clientId,
      client_secret: this.app.clientSecret,
      redirect_uri: this.app.redirectUri,
    });
    const grant = this.#grants.get(code);
    this.#grants.delete(code);
    // GitHub は、断るときも 200 を返す
    if (grant?.challenge !== createHash("sha256").update(verifier).digest("base64url")) {
      return Response.json({ error: "bad_verification_code" });
    }
    const token = `gho_${randomUUID()}`;
    this.tokens.set(token, grant.accountId);
    return Response.json({ access_token: token, scope: "", token_type: "bearer", ...this.tokenFields });
  }

  #readUser(request: Request): Response {
    assert.ok(request.headers.get("user-agent"));
    const id = this.tokens.get(request.headers.get("authorization")?.replace("Bearer ", "") ?? "");
    return id === undefined ? Response.json({ message: "Bad credentials" }, { status: 401 }) : Response.json({ id });
  }
}
