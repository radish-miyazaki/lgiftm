// 一覧を開いてから、API に頼み、応答を読むまでをつないで動かす。API は偽物を使う。
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  closed,
  type Gallery$,
  type Message$,
  Message$UserCancelledDelete,
  Message$UserClickedCopy,
  Message$UserClickedDelete,
  Message$UserClickedMore,
  Message$UserClickedOpen,
  Message$UserConfirmedDelete,
  update,
  view,
} from "../../build/dev/javascript/client/client/gallery.mjs";
import { parse } from "../../build/dev/javascript/core/core/image_id.mjs";
import { Result$Ok$0, Result$isOk } from "../../build/dev/javascript/prelude.mjs";
import { to_string } from "../../build/dev/javascript/lustre/lustre/element.mjs";
import { limit } from "./request_limit.ts";

process.env["TZ"] = "Asia/Tokyo";
Object.assign(globalThis, { IMAGE_ORIGIN: "https://img.example" });

type Row = Record<string, unknown>;

const createUrl = (letter: string) => `https://img.example/i/${letter.repeat(26)}.gif`;

const row = (letter: string, changes: Row = {}): Row => ({
  id: letter.repeat(26),
  url: createUrl(letter),
  phrase: "lgtm",
  // 日本時間の 2026/12/29 9:05
  published_at: 1_798_502_700,
  is_stopped: false,
  ...changes,
});

function start(context: TestContext, answers: (() => Response | Promise<Response>)[], reducesMotion = false) {
  const requests: string[] = [];
  const moves: string[] = [];
  class HTMLDialogElement {
    id: string;
    constructor(id: string) {
      this.id = id;
    }
    showModal() {
      moves.push(`showModal ${this.id}`);
    }
    scrollIntoView() {
      moves.push(`show ${this.id}`);
    }
    // focus.restore だけが、引数を渡す
    focus(options?: FocusOptions) {
      moves.push(`${options === undefined ? "move" : "restore"} ${this.id}`);
    }
  }
  const body = {};
  Object.assign(globalThis, {
    HTMLDialogElement,
    // フォーカスのあった要素が、いつも消えたことにする
    document: { body, activeElement: body, getElementById: (id: string) => new HTMLDialogElement(id) },
  });
  Object.assign(globalThis, { requestAnimationFrame: queueMicrotask });
  Object.assign(globalThis, { matchMedia: () => ({ matches: reducesMotion }) });
  context.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    requests.push(`${init.method} ${path}`);
    return (answers.shift() ?? assert.fail)();
  });
  let gallery: Gallery$ = closed;
  const act = async (message: Message$) => {
    const [next, effect] = update(gallery, message);
    gallery = next;
    const sent: Message$[] = [];
    const { synchronous, before_paint } = Object(effect);
    for (const run of before_paint) run({ dispatch: assert.fail, root: () => undefined });
    for (const run of synchronous) run({ dispatch: (value: Message$) => sent.push(value) });
    for (let i = 0; i < 5; i++) await setImmediate();
    for (const value of sent) await act(value);
  };
  const html = () => to_string(view(gallery)).replaceAll("<wbr>", "");
  return { requests, moves, act, html };
}

test("開くと初めから読み、「もっと見る」で、受け取った位置の続きを読む", async (t) => {
  const { requests, moves, act, html } = start(t, [
    () => Response.json({ images: [row("a"), row("b")], next: "1798502700.b&c" }),
    () => Response.json({ images: [row("c"), row("d")], next: null }),
  ]);
  await act(Message$UserClickedOpen());
  assert.equal(moves[0], "showModal gallery");
  moves.length = 0;
  await act(Message$UserClickedMore());
  // 「もっと見る」が消えるので、一覧に移す
  assert.deepEqual(moves, ["restore gallery-list"]);
  assert.match(html(), /<div(?=[^>]* id="gallery-list")(?=[^>]* tabindex="0")(?=[^>]* autofocus)/);
  assert.deepEqual(requests, ["GET /api/images", "GET /api/images?after=1798502700.b%26c"]);
  const urls = [...html().matchAll(/<img[^>]* src="([^"]*)"/g)].map(([, url]) => url);
  assert.deepEqual(urls, ["a", "b", "c", "d"].map(createUrl));
  assert.equal(html().split(">2026/12/29 9:05<").length, 5);
});

test("この環境の画像の URL でなければ、画像もリンクも出さない", async (t) => {
  const id = "a".repeat(26);
  for (const url of [
    `https://img-other.example/i/${id}.gif`,
    `https://img.example.other/i/${id}.gif`,
    `http://img.example/i/${id}.gif`,
    `https://img.example/i/${"b".repeat(26)}.gif`,
    `https://img.example/i/${id}.gif?a`,
    `https://img.example/${id}.gif`,
    "javascript:alert(1)",
    "",
  ]) {
    for (const reducesMotion of [false, true]) {
      const images = [row("a", { url }), row("c")];
      const { act, html } = start(t, [() => Response.json({ images, next: null })], reducesMotion);
      await act(Message$UserClickedOpen());
      const found = [...html().matchAll(/ (?:src|href)="([^"]*)"/g)].map(([, found]) => found);
      assert.deepEqual(found, [createUrl("c")], url);
      assert.equal(html().split("表示できません").length, 2);
      t.mock.restoreAll();
    }
  }
});

test("停止中の画像と、動きを減らす設定の人には、画像を読み込ませない", async (t) => {
  const images = [row("a", { is_stopped: true }), row("b")];
  for (const [reducesMotion, shown, linked] of [
    [false, [createUrl("b")], []],
    [true, [], [createUrl("b")]],
  ] as const) {
    const { act, html } = start(t, [() => Response.json({ images, next: null })], reducesMotion);
    await act(Message$UserClickedOpen());
    const find = (pattern: RegExp) => [...html().matchAll(pattern)].map(([, url]) => url);
    assert.deepEqual(find(/ src="([^"]*)"/g), shown);
    assert.deepEqual(find(/ href="([^"]*)"/g), linked);
    assert.equal(html().split("停止中").length, 2);
    t.mock.restoreAll();
  }
});

test("読めない応答は、空の一覧とせずに、読み込めなかったとする", async (t) => {
  const failed = "公開した画像を読み込めませんでした";
  for (const [answer, text] of [
    [() => new Response(null, { status: 500 }), failed],
    [() => Response.json({ error: "failed" }, { status: 500 }), failed],
    [() => Promise.reject(new TypeError("つながらない")), failed],
    [() => new Response("<html>"), failed],
    [() => Response.json({ next: null }), failed],
    [() => Response.json({ images: [row("a", { phrase: "other" })], next: null }), failed],
    [() => Response.json({ images: [row("a", { id: "../a" })], next: null }), failed],
    [() => Response.json({ images: [row("a", { published_at: "1" })], next: null }), failed],
    [() => Response.json({ error: "not-logged-in" }, { status: 401 }), "ログインの有効期限が切れています"],
    [limit, "今日使える回数の上限に達しました"],
  ] as const) {
    const { moves, act, html } = start(t, [answer, () => Response.json({ images: [], next: null })]);
    await act(Message$UserClickedOpen());
    assert.ok(html().includes(text), html());
    await act(Message$UserClickedMore());
    assert.ok(html().includes("公開した画像はまだありません"), html());
    assert.deepEqual(moves, ["showModal gallery", "move gallery-list"]);
    t.mock.restoreAll();
  }
});

test("続きを読み直したときは、フォーカスのあるボタンが消えたときだけ、一覧に移す", async (t) => {
  const { requests, moves, act } = start(t, [
    () => Response.json({ images: [row("a")], next: "1.a" }),
    () => new Response(null, { status: 500 }),
    () => Response.json({ images: [row("b")], next: "1.b" }),
  ]);
  await act(Message$UserClickedOpen());
  moves.length = 0;
  await act(Message$UserClickedMore());
  assert.deepEqual(moves, []);
  await act(Message$UserClickedMore());
  assert.deepEqual(moves, ["restore gallery-list"]);
  assert.deepEqual(requests, ["GET /api/images", ...Array(2).fill("GET /api/images?after=1.a")]);
});

test("ログインの有効期限が切れた後に読み直すと、前の画像を消し、初めから読む", async (t) => {
  const { requests, moves, act, html } = start(t, [
    () => Response.json({ images: [row("a"), row("b")], next: "1.b" }),
    () => Response.json({ error: "not-logged-in" }, { status: 401 }),
    () => Response.json({ images: [row("c")], next: null }),
  ]);
  await act(Message$UserClickedOpen());
  await act(Message$UserClickedMore());
  await act(Message$UserClickedMore());
  assert.deepEqual(requests, ["GET /api/images", "GET /api/images?after=1.b", "GET /api/images"]);
  const urls = [...html().matchAll(/<img[^>]* src="([^"]*)"/g)].map(([, url]) => url);
  assert.deepEqual(urls, [createUrl("c")]);
  // 「もっと見る」が画面の外に出るので、フォーカスがボタンに残っていても、一覧に移す
  assert.deepEqual(moves, ["showModal gallery", "restore gallery-list", "move gallery-list"]);
});

function toId(letter: string) {
  const result = parse(letter.repeat(26));
  assert.ok(Result$isOk(result));
  return Result$Ok$0(result)!;
}

test("確認した後に、押した画像の削除を 1 回だけ頼み、応答の番号で結果を分ける", async (t) => {
  const empty = (status: number) => () => new Response(null, { status });
  const unknown = "削除できたか確認できませんでした";
  const refused = "この画像を削除できませんでした";
  for (const [answers, text, isRemoved] of [
    [[empty(204)], "削除しました", true],
    [[empty(202)], "削除を受け付けました", true],
    [[empty(404)], refused, false],
    // 送り直す前に別のアカウントに替わると、公開中の画像でも 404 になる
    [[empty(500), empty(404)], refused, false],
    [[empty(500), empty(204)], "削除しました", true],
    [[() => Response.json({ error: "not-logged-in" }, { status: 401 })], "ログインの有効期限が切れています", false],
    [[empty(403)], unknown, false],
    [[empty(500)], unknown, false],
    [[() => new Response("ok")], unknown, false],
    [[limit], "今日使える回数の上限に達しました", false],
    [[() => Promise.reject(new TypeError("つながらない"))], unknown, false],
  ] as const) {
    const { requests, moves, act, html } = start(t, [
      () => Response.json({ images: [row("a"), row("b")], next: null }),
      ...answers,
    ]);
    await act(Message$UserClickedOpen());
    moves.length = 0;
    await act(Message$UserClickedDelete(toId("b")));
    // 続けて Enter を押しても、削除しない
    assert.deepEqual(moves, ["move cancel-delete"]);
    assert.equal(requests.length, 1);
    for (const _ of answers) await act(Message$UserConfirmedDelete());
    const sent = answers.map(() => `DELETE /api/images/${"b".repeat(26)}`);
    assert.deepEqual(requests, ["GET /api/images", ...sent]);
    assert.ok(html().includes(text), html());
    assert.deepEqual(
      ["a", "b"].map((letter) => html().includes(createUrl(letter))),
      [true, !isRemoved],
    );
    // 失敗したら、フォーカスを移さずに、理由とボタンを見せる。
    // 画像と一緒に押したボタンが消えるときは、結果の文にフォーカスを移す
    const shown = "show delete-confirmation";
    const failures = answers.map(() => shown);
    assert.deepEqual(moves.slice(1), isRemoved ? [...failures.slice(1), "move delete-result"] : failures);
    assert.equal(html().includes('id="delete-confirmation"'), !isRemoved);
    assert.equal(html().includes('id="delete-result"'), isRemoved);
    t.mock.restoreAll();
  }
});

test("削除をやめると、元の「削除」のボタンにフォーカスを戻す", async (t) => {
  const { requests, moves, act, html } = start(t, [() => Response.json({ images: [row("a"), row("b")], next: null })]);
  await act(Message$UserClickedOpen());
  await act(Message$UserClickedDelete(toId("b")));
  await act(Message$UserCancelledDelete());
  const id = `delete-${"b".repeat(26)}`;
  assert.equal(moves.at(-1), `move ${id}`);
  assert.ok(html().includes(`id="${id}"`));
  assert.equal(requests.length, 1);
});

test("続きを読む間に削除したら、同じ位置から読み直す", async (t) => {
  // 続きの応答は、どちらも届かない
  const wait = () => new Promise<Response>(() => {});
  const { requests, act, html } = start(t, [
    () => Response.json({ images: [row("a"), row("b")], next: "1.b" }),
    wait,
    () => new Response(null, { status: 204 }),
    wait,
  ]);
  await act(Message$UserClickedOpen());
  await act(Message$UserClickedMore());
  await act(Message$UserClickedDelete(toId("a")));
  await act(Message$UserConfirmedDelete());
  const more = "GET /api/images?after=1.b";
  assert.deepEqual(requests, ["GET /api/images", more, `DELETE /api/images/${"a".repeat(26)}`, more]);
  assert.ok(html().includes("読み込んでいます"));
});

test("押した画像の Markdown をコピーし、できたかを知らせる", async (t) => {
  const { moves, act, html } = start(t, [() => Response.json({ images: [row("a"), row("b")], next: null })]);
  const written: string[] = [];
  const answers = [() => Promise.resolve(), () => Promise.reject(new Error("許可がない"))];
  const clipboard = {
    writeText(text: string) {
      written.push(text);
      return (answers.shift() ?? assert.fail)();
    },
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard } });
  await act(Message$UserClickedOpen());
  await act(Message$UserClickedCopy(toId("b"), "![LGTM](b)"));
  assert.deepEqual(written, ["![LGTM](b)"]);
  assert.ok(html().includes("コピーしました"));
  moves.length = 0;
  await act(Message$UserClickedCopy(toId("b"), "![LGTM](b)"));
  assert.ok(html().includes("コピーできませんでした"));
  assert.ok(!html().includes("コピーしました"));
  // 一覧の下の端でも見えるように、フォーカスはボタンに残したまま、代わりの文を見せる
  assert.deepEqual(moves, ["show uncopied"]);
  assert.ok(html().includes('id="uncopied"'));
});
