// 書き出しから、発行の要求と応答までをつないで動かす。Web Worker と API は偽物を使う。
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type {
  Request as WorkerRequest,
  Response as WorkerResponse,
} from "../../build/dev/javascript/client/client/platform/player.ts";
import {
  app,
  Message$ApiCheckedAccount,
  Message$UserClickedExport,
  Message$UserClickedPublish,
  type Message$,
} from "../../build/dev/javascript/client/client/page.mjs";
import { Result$Ok, Result$Ok$0 } from "../../build/dev/javascript/client/gleam.mjs";
import { dispatch, send, start_server_component } from "../../build/dev/javascript/lustre/lustre.mjs";
import { register_callback } from "../../build/dev/javascript/lustre/lustre/server_component.mjs";
import { limit, LIMITED, LIMITED_HTML } from "./request_limit.ts";

Object.assign(globalThis, { IMAGE_ORIGIN: "https://img.example" });
const IMAGE = `https://img.example/i/${"a".repeat(26)}.gif`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let delays: number[] = [];
let parts = [Uint8Array.of(71, 73), Uint8Array.of(70)];

// 開くと delays の GIF か静止画になり、書き出すと決まった GIF を返す
class FakeWorker {
  onmessage?: (event: { data: WorkerResponse }) => void;
  postMessage({ kind }: WorkerRequest) {
    const data: WorkerResponse =
      kind === "open"
        ? { kind: "opened", delays, picture: { width: 1, height: 1, close() {} } }
        : { kind: "exported", parts };
    queueMicrotask(() => this.onmessage?.({ data }));
  }
  terminate() {}
}

type Sent = { path: string; key: string; phrase: string | null; init: RequestInit };

async function start(context: TestContext, answers: (() => Response | Promise<Response>)[]) {
  const sent: Sent[] = [];
  const listeners = new Map<string, (event: object) => void>();
  Object.assign(globalThis, {
    Worker: FakeWorker,
    document: {
      addEventListener: (name: string, listener: (event: object) => void) => listeners.set(name, listener),
      querySelector: () => null,
    },
    addEventListener() {},
    location: { href: "https://a.example/" },
    matchMedia: () => ({ matches: false }),
  });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  const { signal } = new AbortController();
  const { mock: timeout } = context.mock.method(AbortSignal, "timeout", () => signal);
  context.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.equal(init.signal, signal);
    assert.deepEqual(timeout.calls.at(-1)?.arguments, [120_000]);
    const url = new URL(path, "https://a.example");
    const key = url.searchParams.get("key") ?? "";
    sent.push({ path: url.pathname, key, phrase: url.searchParams.get("phrase"), init });
    return (answers.shift() ?? assert.fail)();
  });
  const runtime = Result$Ok$0(start_server_component(app(), undefined));
  assert.ok(runtime);
  const updates: string[] = [];
  send(
    runtime,
    register_callback((update) => void updates.push(JSON.stringify(update))),
  );
  const settle = async () => {
    for (let i = 0; i < 5; i++) await setImmediate();
  };
  // 押せるボタンの動きは page_test.gleam で確かめ、ここではメッセージを直接送る
  const act = async (message: Message$) => {
    updates.length = 0;
    send(runtime, dispatch(message));
    await settle();
  };
  await settle();
  await act(Message$ApiCheckedAccount(Result$Ok(true)));
  const drop = async () => {
    updates.length = 0;
    listeners.get("drop")!({ preventDefault() {}, dataTransfer: { files: [{ name: "a.gif", size: 1 }] } });
    await settle();
  };
  await drop();
  await act(Message$UserClickedExport());
  return {
    sent,
    act,
    drop,
    settle,
    publish: () => act(Message$UserClickedPublish()),
    shows: (text: string) => updates.some((update) => update.includes(text)),
  };
}

const refuse = (error: string, status: number) => () => Response.json({ error }, { status });
const succeed = () => Response.json({ url: IMAGE });

test("書き出した GIF を、番号と文言の名前を付けて送り、返された URL へのリンクを出す", async (t) => {
  const page = await start(t, [succeed]);
  assert.equal(page.sent.length, 0);
  await page.publish();
  const [first, ...others] = page.sent;
  assert.ok(first && others.length === 0);
  const { path, key, phrase, init } = first;
  assert.deepEqual([path, phrase, init.method], ["/api/images", "lgtm", "POST"]);
  assert.match(key, UUID);
  assert.equal(new Headers(init.headers).get("content-type"), "image/gif");
  assert.equal(new Headers(init.headers).get("accept"), "application/json");
  assert.ok(["same-origin", "include"].includes(init.credentials ?? "same-origin"));
  assert.equal(init.redirect, "error");
  // 長さが決まっている本文なので、ブラウザが Content-Length を付ける
  assert.ok(init.body instanceof Blob);
  assert.equal(await init.body.text(), "GIF");
  assert.ok(page.shows(IMAGE));
});

test("答えが来るまでは、続けて押しても 1 回だけ送り、ドロップした画像を開かない", async (t) => {
  const answer = Promise.withResolvers<Response>();
  const page = await start(t, [() => answer.promise]);
  await page.publish();
  await page.publish();
  await page.act(Message$UserClickedExport());
  assert.equal(page.sent.length, 1);
  await page.drop();
  assert.ok(!page.shows("読み込んでいます"));
  answer.resolve(succeed());
  await page.settle();
  assert.ok(page.shows(IMAGE));
});

test("答えを待つ間だけ、ページを離れる前に確認を出す", async (t) => {
  // 付けたままだと、前のページに戻ったときに、ブラウザが残しておいた画面を使えないことがある
  const isRemoved = () => (Object(globalThis).onbeforeunload ?? null) === null;
  const asks = () => {
    const event = new Event("beforeunload", { cancelable: true });
    Object(globalThis).onbeforeunload?.(event);
    return event.defaultPrevented;
  };
  const failure = Promise.withResolvers<Response>();
  const success = Promise.withResolvers<Response>();
  const page = await start(t, [() => failure.promise, () => success.promise]);
  assert.ok(isRemoved());
  for (const [answer, response] of [
    [failure, refuse("failed", 500)()],
    [success, succeed()],
  ] as const) {
    await page.publish();
    assert.equal(asks(), true);
    answer.resolve(response);
    await page.settle();
    assert.ok(isRemoved());
  }
});

test("失敗した後は同じ番号で送り直し、番号が使えないときだけ新しい番号にする", async (t) => {
  for (const [answer, isSame] of [
    [refuse("failed", 500), true],
    [refuse("running", 409), true],
    [refuse("not-logged-in", 401), true],
    [refuse("daily-limit-reached", 429), true],
    [refuse("stopped", 503), true],
    [refuse("total-limit-reached", 503), true],
    [refuse("not-allowed", 403), true],
    [() => assert.fail("つながらない"), true],
    [limit, true],
    [refuse("key-used", 409), false],
  ] as const) {
    const page = await start(t, [answer, succeed]);
    await page.publish();
    assert.ok(!page.shows(IMAGE));
    await page.publish();
    const [first, second] = page.sent.map(({ key }) => key);
    assert.match(second ?? "", UUID);
    assert.equal(first === second, isSame);
    assert.ok(page.shows(IMAGE));
  }
});

test("300 コマを超えた GIF は、発行できないと知らせる", async (t) => {
  t.after(() => (delays = []));
  for (const count of [300, 301]) {
    delays = Array(count).fill(10);
    const page = await start(t, []);
    assert.equal(page.shows("フレーム数が 300\u00a0を"), count > 300);
  }
});

test("書き出した GIF の容量を出す", async (t) => {
  const before = parts;
  t.after(() => (parts = before));
  parts = [new Uint8Array(1_000_000), new Uint8Array(230_000)];
  const page = await start(t, []);
  assert.ok(page.shows("作成しました（1.23\u00a0MB）"));
});

test("書き出すたびに、新しい番号にする", async (t) => {
  const page = await start(t, [succeed, succeed]);
  await page.publish();
  await page.act(Message$UserClickedExport());
  await page.publish();
  const [first, second] = page.sent;
  assert.ok(first && second && first.key !== second.key);
});

test("1 日に使える回数を超えて断られたときだけ、いつ使えるかを知らせる", async (t) => {
  const answer = (body: object, status = 429) => [Response.json(body, { status }), false] as const;
  for (const [response, isLimited] of [
    [limit(), true],
    // 短い間に送りすぎて断られた。少し待てば使える
    answer({ ...LIMITED, error_code: 1015, error_name: "rate_limited" }),
    answer({ ...LIMITED, error_code: "1027" }),
    answer({ title: LIMITED.title }),
    answer(LIMITED, 500),
    answer(LIMITED, 200),
    answer({ error: "daily-limit-reached" }),
    answer({ error: 1027 }),
    [new Response(LIMITED_HTML, { status: 429 }), false],
    [new Response("error code: 1027", { status: 429 }), false],
    [new Response("1027", { status: 429 }), false],
    [new Response(null, { status: 429 }), false],
  ] as const) {
    const page = await start(t, [() => response]);
    await page.publish();
    assert.equal(page.shows("公開できませんでした"), isLimited);
    assert.equal(page.shows("今日使える回数の上限に達しました"), isLimited);
  }
});

test("断られた理由の名前を読み、読めない応答は、確かめられなかったとする", async (t) => {
  const unknown = "公開できたか確認できませんでした";
  for (const [answer, text] of [
    [refuse("not-allowed", 403), "招待された人だけです"],
    [refuse("stopped", 503), "新しい画像は公開できません"],
    [refuse("unknown-name", 500), unknown],
    [() => new Response(null, { status: 403 }), unknown],
    [() => new Response("<html>", { status: 429 }), unknown],
    [() => new Response("<html>"), unknown],
    [() => assert.fail("つながらない"), unknown],
    [() => Response.json({ url: 1 }), unknown],
    // 貼り付けて使うので、この環境の画像の URL でなければ出さない
    [() => Response.json({ url: IMAGE.replace("img", "img-other") }), unknown],
    [() => Response.json({ url: IMAGE }, { status: 500 }), unknown],
  ] as const) {
    const page = await start(t, [answer]);
    await page.publish();
    assert.ok(page.shows(text));
    assert.ok(!page.shows(IMAGE));
  }
});
