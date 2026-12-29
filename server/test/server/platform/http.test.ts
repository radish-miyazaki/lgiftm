// 届いた要求の読み方、応答の作り方と、外に送る要求。
import assert from "node:assert/strict";
import { test } from "node:test";
import { Result$Error$0, Result$isOk, Result$Ok$0 } from "../../../build/dev/javascript/server/gleam.mjs";
import { Option$None, Option$Some } from "../../../build/dev/javascript/gleam_stdlib/gleam/option.mjs";
import {
  Answer$Answer$body,
  Answer$Answer$status,
  cookie,
  get,
  has_query,
  header,
  method,
  network,
  path,
  post_form,
  query,
  Reply$Reply,
  SendError$Unreachable$reason,
} from "../../../build/dev/javascript/server/server/platform/http.mjs";
import { type Fetch, toResponse } from "../../../build/dev/javascript/server/server/platform/http.ts";
import { listOf } from "./list.ts";

const URL = "https://service.example/path";
const readCookie = (text: string) => cookie(new Request(URL, { headers: { cookie: text } }), "a");

test("ない引数は空の文字列に、ないか空のヘッダーは None にする", () => {
  const request = new Request(`${URL}?a=1%202&a=3&b=`, {
    headers: { origin: "https://screen.example", "x-empty": "" },
  });
  assert.deepEqual(
    ["a", "b", "c"].map((name) => query(request, name)),
    ["1 2", "", ""],
  );
  assert.deepEqual(
    ["a", "b", "c"].map((name) => has_query(request, name)),
    [true, true, false],
  );
  assert.deepEqual(header(request, "Origin"), Option$Some("https://screen.example"));
  assert.deepEqual(header(request, "content-type"), Option$None());
  assert.deepEqual(header(request, "x-empty"), Option$None());
});

test("method と、引数を除いた path を読む", () => {
  const request = new Request(`${URL}/a%2Fb/?c=/d#e`, { method: "POST" });
  assert.deepEqual([method(request), path(request)], ["POST", "/path/a%2Fb/"]);
});

test("送り元のネットワークを、Cloudflare が付けるヘッダーだけから読む", () => {
  const read = (headers: Record<string, string>) => network(new Request(URL, { headers }));
  const other = { "x-forwarded-for": "192.0.2.9", "x-real-ip": "192.0.2.9" };
  assert.deepEqual(read({ ...other, "cf-connecting-ip": "192.0.2.1" }), Option$Some("192.0.2.1"));
  assert.deepEqual(read({ ...other, "cf-connecting-ip": "2001:db8:1:2:3::4" }), Option$Some("2001:db8:1:2"));
  assert.deepEqual(read(other), Option$None());
});

test("名前が全部同じ Cookie だけを読む", () => {
  assert.equal(readCookie("a=1"), "1");
  assert.equal(readCookie("aa=1; b=2; a=3; a=4"), "3");
  assert.equal(readCookie("a=1=2.3"), "1=2.3");
  for (const text of ["", "a", "a=", "A=1", "ba=1", "b=a=1"]) assert.equal(readCookie(text), "", text);
  assert.equal(cookie(new Request(URL), "a"), "");
});

test("応答に、状態コード、本文と、同じ名前のヘッダーを全部入れる", async () => {
  const headers = listOf<[string, string]>(
    ["set-cookie", "a=1"],
    ["set-cookie", "b=2"],
    ["content-type", "application/json"],
  );
  const response = toResponse(Reply$Reply(201, headers, "{}"));
  assert.equal(response.status, 201);
  assert.deepEqual(response.headers.getSetCookie(), ["a=1", "b=2"]);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(await response.text(), "{}");
});

test("本文が空なら、本文を付けられない状態コードでも応答を作る", () => {
  const response = toResponse(Reply$Reply(204, listOf(), ""));
  assert.equal(response.status, 204);
  assert.equal(response.body, null);
});

// 送った要求を覚え、reply の応答を返す
function record(reply: () => Response) {
  const sent: { request: Request; init: RequestInit }[] = [];
  const fetch: Fetch = async (url, init) => {
    sent.push({ request: new Request(url, init), init });
    return reply();
  };
  return { sent, fetch };
}

test("GET の要求を、本文を付けずに送る", async () => {
  const { sent, fetch } = record(() => new Response("本文", { status: 404 }));
  const result = await get(fetch, URL, listOf(["accept", "text/plain"]));
  assert.ok(Result$isOk(result));
  const answer = Result$Ok$0(result)!;
  assert.deepEqual([Answer$Answer$status(answer), Answer$Answer$body(answer)], [404, "本文"]);
  const [{ request, init } = assert.fail()] = sent;
  assert.deepEqual([request.method, request.url, request.body], ["GET", URL, null]);
  assert.deepEqual([...request.headers], [["accept", "text/plain"]]);
  assert.ok(init.signal);
});

test("フォームを POST で送る", async () => {
  const { sent, fetch } = record(() => new Response());
  const fields = listOf<[string, string]>(["a", "1&"], ["b", "2"]);
  assert.ok(Result$isOk(await post_form(fetch, URL, listOf(["accept", "application/json"]), fields)));
  const [{ request } = assert.fail()] = sent;
  assert.deepEqual([request.method, request.url], ["POST", URL]);
  assert.deepEqual(
    [...request.headers],
    [
      ["accept", "application/json"],
      ["content-type", "application/x-www-form-urlencoded;charset=UTF-8"],
    ],
  );
  assert.equal(await request.text(), "a=1%26&b=2");
});

test("ほかの URL に移る応答を、移らずに返す", async () => {
  const { sent, fetch } = record(
    () => new Response(null, { status: 302, headers: { location: "https://other.example" } }),
  );
  const result = await get(fetch, URL, listOf());
  assert.ok(Result$isOk(result));
  assert.equal(Answer$Answer$status(Result$Ok$0(result)!), 302);
  assert.deepEqual(
    sent.map(({ init }) => init.redirect),
    ["manual"],
  );
});

test("つながらないときと、本文を読めないときは、理由だけを返す", async () => {
  const broken = new ReadableStream({ start: (controller) => controller.error(new TypeError("途中で切れた")) });
  const cases: [Fetch, string][] = [
    [() => Promise.reject(new TypeError("つながらない")), "TypeError: つながらない"],
    [async () => new Response(broken), "TypeError: 途中で切れた"],
  ];
  for (const [fetch, reason] of cases) {
    const result = await get(fetch, URL, listOf());
    assert.ok(!Result$isOk(result));
    assert.equal(SendError$Unreachable$reason(Result$Error$0(result)!), reason);
  }
});

test("応答が来なければ、10 秒であきらめる", async (t) => {
  const waits: number[] = [];
  t.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
    waits.push(milliseconds);
    return AbortSignal.abort(new DOMException("時間切れ", "TimeoutError"));
  });
  const fetch: Fetch = async (_url, init) => {
    init.signal?.throwIfAborted();
    return new Response();
  };
  const result = await get(fetch, URL, listOf());
  assert.ok(!Result$isOk(result));
  assert.equal(SendError$Unreachable$reason(Result$Error$0(result)!), "TimeoutError: 時間切れ");
  assert.deepEqual(waits, [10_000]);
});
