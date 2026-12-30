// 画面の操作から API への要求までをつないで動かす。API、アドレス欄、localStorage は偽物を使う。
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  app,
  Message$PlayerOpenedImage,
  Message$UserClickedLogin,
  Message$UserClickedLogout,
} from "../../build/dev/javascript/client/client/page.mjs";
import { Result$Ok$0, toList } from "../../build/dev/javascript/client/gleam.mjs";
import { dispatch, send, start_server_component } from "../../build/dev/javascript/lustre/lustre.mjs";
import { register_callback } from "../../build/dev/javascript/lustre/lustre/server_component.mjs";
import { limit } from "./request_limit.ts";

const GITHUB = "https://github.com/login/oauth/authorize?state=a";
const CHECK = "GET /api/auth/session";
const LOGIN = "POST /api/auth/login";
const LOGOUT = "POST /api/auth/logout";

type Answer = () => Response | Promise<Response>;

// marks は、前に開いたときに付けた印。null なら、localStorage を使えない
async function start(context: TestContext, answers: Record<string, Answer>, marks: string[] | null = ["login"]) {
  const requests: string[] = [];
  const opened: string[] = [];
  const stored = new Set(marks);
  const listeners = new Map<string, (event: object) => void>();
  Object.assign(globalThis, {
    document: { addEventListener() {} },
    addEventListener: (name: string, listener: (event: object) => void) => listeners.set(name, listener),
    location: { assign: (url: string) => opened.push(url) },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: () => ({
      getItem: (name: string) => (marks === null ? assert.fail("使えない") : stored.has(name) ? "1" : null),
      setItem: (name: string) => (marks === null ? assert.fail("使えない") : stored.add(name)),
      removeItem: (name: string) => (marks === null ? assert.fail("使えない") : stored.delete(name)),
    }),
  });
  const { signal } = new AbortController();
  const { mock: timeout } = context.mock.method(AbortSignal, "timeout", () => signal);
  context.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.equal(init.signal, signal);
    assert.deepEqual(timeout.calls.at(-1)?.arguments, [30_000]);
    for (const name of ["content-type", "accept"]) {
      assert.equal(new Headers(init.headers).get(name), "application/json");
    }
    // 同じホスト名への要求には、何も書かなければ Cookie が付く
    assert.ok(["same-origin", "include"].includes(init.credentials ?? "same-origin"));
    assert.equal(init.redirect, "error");
    const request = `${init.method} ${path}`;
    requests.push(request);
    return (answers[request] ?? assert.fail)();
  });
  const runtime = Result$Ok$0(start_server_component(app(), undefined));
  assert.ok(runtime);
  const updates: string[] = [];
  const settle = async () => {
    for (let i = 0; i < 5; i++) await setImmediate();
  };
  send(
    runtime,
    register_callback((update) => void updates.push(JSON.stringify(update))),
  );
  await settle();
  return {
    requests,
    opened,
    stored,
    settle,
    shows: (text: string) => updates.some((update) => update.includes(text)),
    // 押せるボタンの動きは page_test.gleam で確かめ、ここではメッセージを直接送る
    async act(message: Parameters<typeof dispatch>[0]) {
      updates.length = 0;
      send(runtime, dispatch(message));
      await settle();
    },
    async restore(persisted: boolean) {
      updates.length = 0;
      listeners.get("pageshow")!({ persisted });
      await settle();
    },
  };
}

const session = (isLoggedIn: unknown) => () => Response.json({ is_logged_in: isLoggedIn });

test("ログインを始めて、返された URL を開く", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = await start(t, { [LOGIN]: () => Response.json({ url: GITHUB }) }, []);
  assert.ok(page.shows("GitHub でログイン") && !page.shows("ログアウト"));
  await page.act(Message$UserClickedLogin());
  assert.deepEqual(page.opened, [GITHUB]);
  assert.deepEqual(page.requests, [LOGIN]);
  assert.deepEqual([...page.stored], ["login"]);
});

test("GitHub の画面から「戻る」で続きが出たときだけ、ログインしているかを聞き直す", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [isLoggedIn, change] of [
    [true, "ログアウト"],
    // 同じ文のボタンが残り、押せるようになる
    [false, "disabled"],
  ] as const) {
    const answers = { [LOGIN]: () => Response.json({ url: GITHUB }), [CHECK]: session(isLoggedIn) };
    const page = await start(t, answers, []);
    await page.act(Message$UserClickedLogin());
    await page.restore(false);
    assert.deepEqual(page.requests, [LOGIN]);
    await page.restore(true);
    assert.deepEqual(page.requests, [LOGIN, CHECK]);
    assert.ok(page.shows(change));
  }
});

test("GitHub に移らないまま 10 秒たったら、ログインをもう一度押せるようにする", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = await start(t, { [LOGIN]: () => Response.json({ url: GITHUB }) }, []);
  await page.act(Message$UserClickedLogin());
  // 前の更新を消すために、画面を変えない出来事を起こす
  await page.restore(false);
  t.mock.timers.tick(9_999);
  await page.settle();
  assert.ok(!page.shows("disabled"));
  t.mock.timers.tick(1);
  await page.settle();
  assert.ok(page.shows("disabled"));
});

test("答えを待つ間に画像を開いたら、画面を離れない", async (t) => {
  const answer = Promise.withResolvers<Response>();
  const page = await start(t, { [LOGIN]: () => answer.promise }, []);
  await page.act(Message$UserClickedLogin());
  await page.act(Message$PlayerOpenedImage("a.gif", toList([]), true));
  answer.resolve(Response.json({ url: GITHUB }));
  await page.settle();
  assert.deepEqual(page.opened, []);
});

test("ログインを始められないか、GitHub ではない URL が返れば、画面を離れない", async (t) => {
  for (const answer of [
    () => new Response(null, { status: 500 }),
    () => Response.json({ url: GITHUB }, { status: 403 }),
    () => Response.json({ url: 1 }),
    ...[
      "https://github.com.evil.example/login/oauth/authorize?state=a",
      "https://github.com/login/oauth/authorize",
      `https://evil.example/?${GITHUB}`,
      "http://github.com/login/oauth/authorize?state=a",
      "javascript:alert(1)",
    ].map((url) => () => Response.json({ url })),
    () => new Response("<html>"),
    () => assert.fail("つながらない"),
  ]) {
    const page = await start(t, { [CHECK]: session(false), [LOGIN]: answer });
    await page.act(Message$UserClickedLogin());
    assert.deepEqual(page.opened, []);
    assert.ok(page.shows("開始できませんでした"));
  }
});

test("1 日に使える回数を超えていたら、確認、ログイン、ログアウトのどれでも、いつ使えるかを知らせる", async (t) => {
  const text = "今日使える回数の上限に達しました";
  const checking = await start(t, { [CHECK]: limit, [LOGIN]: limit });
  assert.ok(checking.shows("確認できませんでした") && checking.shows(text));
  await checking.act(Message$UserClickedLogin());
  assert.ok(checking.shows("開始できませんでした") && checking.shows(text));
  assert.deepEqual(checking.opened, []);
  const ending = await start(t, { [CHECK]: session(true), [LOGOUT]: limit });
  await ending.act(Message$UserClickedLogout());
  assert.ok(ending.shows("ログアウトできませんでした") && ending.shows(text));
  // まだログインしているので、印を残す
  assert.deepEqual([...ending.stored], ["login"]);
});

test("ログアウトは、204 のときだけ成功にし、1 秒は次のログインを押せない", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [status, isEnded] of [
    [204, true],
    [200, false],
    [403, false],
    [500, false],
  ] as const) {
    const page = await start(t, { [CHECK]: session(true), [LOGOUT]: () => new Response(null, { status }) });
    assert.ok(page.shows("ログアウト"));
    await page.act(Message$UserClickedLogout());
    assert.equal(page.shows("ログアウトできませんでした"), !isEnded, String(status));
    assert.deepEqual([...page.stored], isEnded ? [] : ["login"], String(status));
    if (!isEnded) continue;
    await page.restore(false);
    t.mock.timers.tick(999);
    await page.settle();
    assert.ok(!page.shows("disabled"));
    t.mock.timers.tick(1);
    await page.settle();
    assert.ok(page.shows("disabled"));
  }
});

test("ログインを押したことがなければ、サーバーに聞かない", async (t) => {
  const page = await start(t, {}, []);
  assert.ok(page.shows("GitHub でログイン") && !page.shows("ログアウト"));
  assert.deepEqual(page.requests, []);
});

test("ログインを押したことがあるか、localStorage を使えなければ、開くたびに聞く", async (t) => {
  for (const answer of [session(true), session(false), () => new Response(null, { status: 500 })]) {
    const page = await start(t, { [CHECK]: answer }, ["login"]);
    assert.deepEqual(page.requests, [CHECK]);
    // ほかのタブでログインしている途中かもしれないので、印を残す
    assert.deepEqual([...page.stored], ["login"]);
    assert.deepEqual((await start(t, { [CHECK]: answer }, null)).requests, [CHECK]);
  }
});

test("localStorage を使えなくても、ログインとログアウトができる", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answers = {
    [CHECK]: session(true),
    [LOGIN]: () => Response.json({ url: GITHUB }),
    [LOGOUT]: () => new Response(null, { status: 204 }),
  };
  const page = await start(t, answers, null);
  await page.act(Message$UserClickedLogout());
  assert.ok(!page.shows("ログアウトできませんでした"));
  // ログアウトの直後は、ログインを押せない
  t.mock.timers.tick(1000);
  await page.settle();
  await page.act(Message$UserClickedLogin());
  assert.deepEqual(page.opened, [GITHUB]);
});

test("確かめた応答の形が違えば、確かめられなかったと知らせる", async (t) => {
  for (const answer of [session("true"), session(1), () => new Response(null, { status: 500 })]) {
    const page = await start(t, { [CHECK]: answer });
    assert.ok(page.shows("確認できませんでした") && !page.shows("ログアウト"));
  }
});
