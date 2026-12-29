// cf build の結果を、Miniflare で動かす。
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { STAGING } from "../../../hosts.ts";
import { start } from "../server/build_output.ts";

const miniflare = start();
after(() => miniflare.dispose());

const get = (path: string) => miniflare.dispatchFetch(`https://example.com${path}`);

test("/api/ の下は、Worker が返す", async () => {
  const version = await get("/api/version");
  assert.equal(version.status, 200);
  assert.deepEqual(Object.keys(Object(await version.json())), ["id", "commit"]);

  const missing = await get("/api/none");
  assert.deepEqual([missing.status, await missing.text()], [404, ""]);
});

test("ログインを始めると、GitHub の URL と、10 分で切れる Cookie を返す", async () => {
  const response = await miniflare.dispatchFetch("https://example.com/api/auth/login", {
    method: "POST",
    headers: { origin: `https://${STAGING.screen}`, "content-type": "application/json" },
  });
  assert.equal(response.status, 200);
  const url = new URL(Object(await response.json()).url);
  assert.equal(url.pathname, "/login/oauth/authorize");
  assert.equal(url.searchParams.get("redirect_uri"), `https://${STAGING.screen}/api/auth/callback`);
  // SHA-256 のハッシュを base64url で書いた長さ
  assert.match(url.searchParams.get("code_challenge") ?? "", /^[\w-]{43}$/);
  assert.match(response.headers.get("set-cookie") ?? "", /^__Host-login=[\w-]{43}\.[\w-]{43}; Path=\/; Max-Age=600;/);
});

test("ログインしていないことを、D1 を読まずに返す", async () => {
  const response = await get("/api/auth/session");
  assert.deepEqual([response.status, await response.json()], [200, { is_logged_in: false }]);
});

test("ほかのパスは、画面の HTML とヘッダーを返す", async () => {
  for (const path of ["/", "/none"]) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), /<div id="app">/, path);
    assert.equal(
      response.headers.get("content-security-policy"),
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      path,
    );
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
  }
});
