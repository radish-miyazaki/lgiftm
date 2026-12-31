// ビルドした Worker に要求を渡して、応答を確かめる。ログインからログアウトまでは、session.test.ts で確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";
import config from "../../../cloudflare.config.ts";
import { BROKEN_DATABASE, createEnv, entrypoints, ORIGIN, REDIRECT_URI, send } from "./api_env.ts";

const env = createEnv(BROKEN_DATABASE);
const request = (path: string, method = "GET", headers: Record<string, string> = {}) =>
  send(new Request(`${ORIGIN}${path}`, { method, headers }), env);

const readBindings = (mode: string) => Object(config({ mode, isPreview: false })).worker.env;

test("設定の binding の名前は、入口で読む名前と同じ", () => {
  const bindings = readBindings("staging");
  assert.deepEqual(Object.keys(bindings).sort(), Object.keys(env).sort());
  assert.equal(bindings.GITHUB_CLIENT_SECRET.type, "secret");
});

test("戻り先のホスト名、Client ID、ログインの回数を数える場所を、環境ごとに分ける", () => {
  const [staging, production] = ["staging", "production"].map((mode) => {
    const { ORIGIN: origin, GITHUB_CLIENT_ID: clientId, LOGIN_LIMITER: limiter } = readBindings(mode);
    // 60 秒に 10 回
    assert.deepEqual(limiter.simple, { limit: 10, period: 60 });
    return [origin.value, limiter.namespace, clientId.value];
  });
  assert.equal(staging?.[0], "https://staging.lgiftm.app");
  assert.equal(production?.[0], "https://lgiftm.app");
  assert.notEqual(staging?.[1], production?.[1]);
  assert.notEqual(staging?.[2], production?.[2]);
});

test("画像の URL は環境ごとに分け、検査前、公開用、停止中の画像は、別の bucket に置く", () => {
  const { IMAGE_ORIGIN: origin, UPLOADS, IMAGES, STOPPED } = readBindings("staging");
  assert.equal(origin.value, "https://img-staging.lgiftm.app");
  assert.equal(readBindings("production").IMAGE_ORIGIN.value, "https://img.lgiftm.app");
  const names = [UPLOADS, IMAGES, STOPPED].map(({ name }) => name);
  assert.equal(new Set(names).size, 3);
  for (const name of names) assert.match(name, /-staging$/);
});

test("1 時間ごとに片付けるのは、bucket のある staging だけ", () => {
  const read = (mode: string) => Object(config({ mode, isPreview: false })).worker.triggers;
  assert.deepEqual(read("staging"), [{ type: "scheduled", schedule: "0 * * * *" }]);
  assert.deepEqual(read("production"), []);
});

test("動いているバージョンの ID と commit を返す", async () => {
  const response = await request("/api/version?a=1");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: "version-id", commit: "commit-sha" });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("外からの要求は、自分を呼ぶ入口に届かない", async () => {
  // fetch があると、要求を受け取れてしまう
  const { PublishStart, PublishFinish, UploadSteps, UploadRanges, CleanupSteps, CleanupGroups } = entrypoints;
  assert.deepEqual(
    [PublishStart, PublishFinish, UploadSteps, UploadRanges, CleanupSteps, CleanupGroups].map(({ prototype }) =>
      Object.getOwnPropertyNames(prototype),
    ),
    [
      ["constructor", "start"],
      ["constructor", "finish"],
      ["constructor", "check", "copy"],
      ["constructor", "check"],
      ["constructor", "compare", "finishDeleting", "abandon", "cleanUploads"],
      ["constructor", "finish"],
    ],
  );
  for (const path of ["/PublishFinish", "/api/PublishFinish", "/api/PublishFinish/finish", "/api/images/finish"]) {
    assert.equal((await request(path, "POST")).status, 404, path);
  }
});

test("画面の URL は、要求の URL からではなく、設定から作る", async () => {
  const start = (origin: string) => {
    const headers = { origin, "content-type": "application/json" };
    return send(new Request("https://other.example/api/auth/login", { method: "POST", headers }), env);
  };
  assert.equal((await start("https://other.example")).status, 403);
  const { url } = Object(await (await start(ORIGIN)).json());
  assert.equal(new URL(url).searchParams.get("redirect_uri"), REDIRECT_URI);
});

test("ほかの path と method には、本文のない 404 を返す", async () => {
  for (const response of [await request("/"), await request("/api/version", "POST")]) {
    assert.equal(response.status, 404);
    assert.equal(await response.text(), "");
  }
});

test("測る入口は残っていない", async () => {
  const image = "/i/measure0000000000000000001.gif";
  for (const path of ["", image, `/try/copy${image}`, `/try/spin-apart${image}`]) {
    for (const method of ["GET", "HEAD", "PUT", "POST", "DELETE"]) {
      const target = `/api/measure${path}`;
      const response = await request(target, method);
      assert.equal(response.status, 404, `${method} ${target}`);
      // 測る入口が断るときの 404 には、このヘッダーがなかった
      assert.equal(response.headers.get("x-content-type-options"), "nosniff", `${method} ${target}`);
      assert.equal(await response.text(), "");
    }
  }
  assert.deepEqual(Object.keys(entrypoints), [
    "CleanupGroups",
    "CleanupSteps",
    "PublishFinish",
    "PublishStart",
    "UploadRanges",
    "UploadSteps",
    "default",
  ]);
});

test("Cookie のないログアウトは、D1 を呼ばずに成功にする", async () => {
  const headers = { origin: ORIGIN, "content-type": "application/json" };
  assert.equal((await request("/api/auth/logout", "POST", headers)).status, 204);
});

test("D1 か計算が失敗したら、理由をログだけに書き、Cookie を変えずに 500 を返す", async (t) => {
  const { mock: log } = t.mock.method(console, "error", () => {});
  const headers = { origin: ORIGIN, "content-type": "application/json", cookie: "__Host-session=session-value" };
  const routes = {
    login: () => request("/api/auth/login", "POST", headers),
    logout: () => request("/api/auth/logout", "POST", headers),
    session: () => request("/api/auth/session", "GET", headers),
  };
  const check = async (send: () => Promise<Response>, reason: string) => {
    log.resetCalls();
    const response = await send();
    assert.equal(response.status, 500);
    assert.equal(await response.text(), "");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(response.headers.getSetCookie(), []);
    assert.deepEqual(
      log.calls.map((call) => call.arguments),
      [["API が失敗した", reason]],
    );
  };
  for (const send of [routes.logout, routes.session]) await check(send, "Error: D1 につながらない");

  const fail = () => {
    throw new TypeError("計算の失敗");
  };
  const { mock: digest } = t.mock.method(crypto.subtle, "digest", fail);
  for (const send of Object.values(routes)) await check(send, "TypeError: 計算の失敗");
  digest.restore();
  t.mock.method(crypto, "getRandomValues", fail);
  await check(routes.login, "TypeError: 計算の失敗");
});
