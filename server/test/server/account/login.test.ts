// session.test.ts のほかに、失敗したときの動きを確かめる。
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { is_from_screen } from "../../../build/dev/javascript/server/server/account/login.mjs";
import worker from "../../../build/dev/javascript/server/server/api_worker.ts";
import { createEnv, ORIGIN, REDIRECT_URI } from "../api_env.ts";
import { backend, migrate } from "../backend.ts";

// GitHub から戻った要求を 1 回送る。GitHub は、token と交換する要求に answer を返す
async function finish(context: TestContext, cookie: string, answer: object = { access_token: "gho_secret" }) {
  const database = await backend.connect();
  await migrate(database);
  await database.batch([database.prepare("INSERT INTO accounts (id, is_allowed) VALUES (7, 1)")]);
  const { mock } = context.mock.method(console, "error", () => {});
  const sent: string[] = [];
  const replies = [answer, { id: 7 }];
  const request = new Request(`${REDIRECT_URI}?state=state&code=code`, {
    headers: { cookie: `__Host-login=${cookie}`, "cf-connecting-ip": "192.0.2.1" },
  });
  const { mock: fetch } = context.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    sent.push(String(init.body ?? ""));
    return Response.json(replies.shift());
  });
  const response = await worker.fetch(request, createEnv(database));
  fetch.restore();
  return {
    status: response.status,
    location: response.headers.get("location"),
    cookies: response.headers.getSetCookie().map((value) => value.split("; Path")[0]),
    sent,
    logs: mock.calls.map((call) => call.arguments),
  };
}

test("ログインの途中で予想していない例外が出ても、画面に戻す", async (t) => {
  const fail = () => {
    throw new TypeError("計算の失敗");
  };
  for (const [name, replace] of [
    ["digest", () => t.mock.method(crypto.subtle, "digest", fail)],
    ["getRandomValues", () => t.mock.method(crypto, "getRandomValues", fail)],
  ] as const) {
    const { mock } = replace();
    const { sent, ...rest } = await finish(t, "state.verifier");
    mock.restore();
    assert.equal(sent.length, 2, name);
    assert.deepEqual(
      rest,
      {
        status: 302,
        location: `${ORIGIN}/?login=failed`,
        cookies: ["__Host-login="],
        logs: [["ログインできない", "TypeError: 計算の失敗"]],
      },
      name,
    );
  }
});

test("ログインの Cookie に . が 2 つ以上あれば、2 つ目から後ろを使わない", async (t) => {
  for (const cookie of ["state.verifier.", "state.verifier.other", "state.verifier.other.other"]) {
    const { location, sent } = await finish(t, cookie);
    assert.equal(location, `${ORIGIN}/`, cookie);
    assert.equal(new URLSearchParams(sent[0]).get("code_verifier"), "verifier", cookie);
  }
});

test("GitHub の応答にある理由は、100 文字に切り、改行を \\n に直してログに書く", async (t) => {
  const { location, logs } = await finish(t, "state.verifier", { error: `a\n${"b".repeat(10_000)}` });
  assert.equal(location, `${ORIGIN}/?login=failed`);
  assert.deepEqual(logs, [["GitHub の応答から token を読めない", `200 "a\\n${"b".repeat(98)}"`]]);
});

test("比べる値が空でも、Origin か Content-Type のない要求と、空の要求は断る", () => {
  const check = (headers: Record<string, string>, origin: string, contentType: string) =>
    is_from_screen(new Request(ORIGIN, { headers }), origin, contentType);
  const [origin, type] = [{ origin: ORIGIN }, { "content-type": "image/gif" }];
  assert.equal(check({ ...origin, ...type }, ORIGIN, "image/gif"), true);
  for (const missing of [{}, { origin: "" }]) {
    for (const expected of [ORIGIN, ""]) assert.equal(check({ ...type, ...missing }, expected, "image/gif"), false);
  }
  for (const missing of [{}, { "content-type": "" }]) {
    for (const expected of ["image/gif", ""]) assert.equal(check({ ...origin, ...missing }, ORIGIN, expected), false);
  }
});
