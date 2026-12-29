// 偽の GitHub と、テスト用のデータベースで、ログインからログアウトまでを動かす。
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { inspect } from "node:util";
import { Option$isSome, Option$Some$0 } from "../../build/dev/javascript/gleam_stdlib/gleam/option.mjs";
import { find } from "../../build/dev/javascript/server/server/account/session.mjs";
import worker from "../../build/dev/javascript/server/server/api_worker.ts";
import { BROKEN_DATABASE, createEnv, ORIGIN, REDIRECT_URI } from "./api_env.ts";
import { backend, migrate } from "./backend.ts";
import { FakeGitHub } from "./fake_github.ts";
import { unwrap } from "./result.ts";

const NOW = Date.UTC(2026, 0, 31) / 1000;
const DAY = 24 * 60 * 60;
// ALLOWED は発行できる。FORMER は、発行した画像はあるが、もう発行できない
const ALLOWED = 7;
const FORMER = 8;
const UNINVITED = 9;

const TOKEN_URL = "https://github.com/login/oauth/access_token";
const USER_URL = "https://api.github.com/user";

// Cloudflare が付ける、送り元のアドレス
const ADDRESS = { "cf-connecting-ip": "192.0.2.1" };
// 画面のスクリプトが送る要求のヘッダー
const SCREEN_HEADERS = { origin: ORIGIN, "content-type": "application/json" };
// ほかのサイトか、画像のホストから送られる要求のヘッダー
const FOREIGN_HEADERS = [
  { "content-type": "application/json" },
  { "content-type": "application/json", origin: "https://images.screen.example" },
  { "content-type": "application/json", origin: "null" },
  { "content-type": "text/plain", origin: ORIGIN },
  { origin: ORIGIN },
];

// Cookie を覚えて送る
class Browser {
  readonly cookies = new Map<string, string>();
  readonly maxAges = new Map<string, number>();

  receive(response: Response): Response {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = cookie.split("; ");
      const [name = "", value = ""] = pair.split("=");
      const maxAge = Number(attributes.find((attribute) => attribute.startsWith("Max-Age="))?.slice(8));
      // __Host- の Cookie は、Path が / で、Secure があり、Domain がないときだけ、ブラウザが受け取る
      assert.deepEqual(attributes, ["Path=/", `Max-Age=${maxAge}`, "Secure", "HttpOnly", "SameSite=Lax"]);
      assert.ok(name.startsWith("__Host-"), name);
      this.maxAges.set(name, maxAge);
      if (maxAge === 0) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }

  request(url: string | URL, init: { method?: string; headers?: Record<string, string> } = {}): Request {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    return new Request(url, { ...init, headers: { ...init.headers, ...(cookie && { cookie }) } });
  }
}

// fetch と時計を差し替えて、API の Worker に要求を送る
async function create(context: TestContext) {
  const database = await backend.connect();
  await migrate(database);
  const exec = async (sql: string) => (await database.batch([database.prepare(sql)]))[0]!.results;
  await exec(`INSERT INTO accounts (id, is_allowed) VALUES (${ALLOWED}, 1), (${FORMER}, 0), (${UNINVITED}, 0)`);
  const env = createEnv(database);
  const github = new FakeGitHub({
    clientId: env.GITHUB_CLIENT_ID,
    clientSecret: env.GITHUB_CLIENT_SECRET,
    redirectUri: REDIRECT_URI,
  });
  context.mock.method(globalThis, "fetch", github.fetch);

  const send = async (request: Request, now = NOW) => {
    // 1 秒に足りない分は、切り捨てられる
    const { mock } = context.mock.method(Date, "now", () => now * 1000 + 999);
    const response = await worker.fetch(request, env);
    mock.restore();
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response;
  };
  const start = async (browser: Browser) => {
    const request = browser.request(`${ORIGIN}/api/auth/login`, { method: "POST", headers: SCREEN_HEADERS });
    const response = browser.receive(await send(request));
    assert.equal(response.status, 200);
    const { url } = Object(await response.json());
    return String(url);
  };
  const finish = async (browser: Browser, url: URL, now?: number, headers: Record<string, string> = ADDRESS) => {
    const response = browser.receive(await send(browser.request(url, { headers }), now));
    assert.equal(response.status, 302);
    assert.equal(await response.text(), "");
    return response.headers.get("location");
  };
  return {
    env,
    exec,
    github,
    send,
    start,
    finish,
    logIn: async (browser: Browser, accountId: number, now?: number) =>
      finish(browser, github.authorize(await start(browser), accountId), now),
    isLoggedIn: async (browser: Browser, now?: number): Promise<unknown> => {
      const response = await send(browser.request(`${ORIGIN}/api/auth/session`), now);
      assert.equal(response.status, 200);
      const body = Object(await response.json());
      // アカウントの ID など、ほかの値は返さない
      assert.deepEqual(Object.keys(body), ["is_logged_in"]);
      return body.is_logged_in;
    },
    // 応答には ID が出ないので、直接読む
    findAccount: async (browser: Browser) => {
      const account = unwrap(await find(database, browser.request(ORIGIN), NOW));
      return Option$isSome(account) ? Option$Some$0(account) : undefined;
    },
    listSessions: async () => (await exec("SELECT account_id FROM sessions")).map((row) => Object(row).account_id),
  };
}

// ログに出た文を集める
function captureLog(context: TestContext): () => string[] {
  const { mock } = context.mock.method(console, "error", () => {});
  return () => mock.calls.map(({ arguments: values }) => values.map((value) => inspect(value)).join(" "));
}

test("ログインしたアカウントを、Cookie で見分ける", async (context) => {
  const { logIn, isLoggedIn, listSessions, exec, github } = await create(context);
  const browser = new Browser();
  assert.equal(await isLoggedIn(browser), false);
  assert.equal(await logIn(browser, ALLOWED), `${ORIGIN}/`);
  assert.deepEqual([...browser.cookies.keys()], ["__Host-session"]);
  assert.equal(await isLoggedIn(browser), true);
  assert.equal(await isLoggedIn(new Browser()), false);
  assert.deepEqual(await listSessions(), [ALLOWED]);

  // D1 には、Cookie の値も token も入れない
  const stored = JSON.stringify(await exec("SELECT * FROM sessions"));
  const secrets = [...browser.cookies.values(), ...github.tokens.keys()];
  assert.equal(secrets.length, 2);
  for (const secret of secrets) assert.ok(!stored.includes(secret));
});

test("2 つのブラウザで別のアカウントにログインすると、それぞれの ID を返す", async (context) => {
  const { logIn, findAccount, exec } = await create(context);
  await exec(`UPDATE accounts SET is_allowed = 1 WHERE id = ${FORMER}`);
  const [browser, other] = [new Browser(), new Browser()];
  await logIn(browser, ALLOWED);
  await logIn(other, FORMER);
  assert.equal(await findAccount(browser), ALLOWED);
  assert.equal(await findAccount(other), FORMER);
  assert.equal(await findAccount(new Browser()), undefined);
});

test("期限つきの token が返っても、ログインできる", async (context) => {
  const { logIn, isLoggedIn, github } = await create(context);
  github.tokenFields = { expires_in: 28800, refresh_token: "ghr_refresh", refresh_token_expires_in: 15897600 };
  const browser = new Browser();
  assert.equal(await logIn(browser, ALLOWED), `${ORIGIN}/`);
  assert.equal(await isLoggedIn(browser), true);
});

test("ログインの値は、毎回変わり、10 分で切れる", async (context) => {
  const { start } = await create(context);
  const [first, second] = [new Browser(), new Browser()];
  const url = await start(first);
  await start(second);
  assert.equal(first.maxAges.get("__Host-login"), 600);

  const [state = "", verifier = ""] = first.cookies.get("__Host-login")?.split(".") ?? [];
  const [otherState, otherVerifier] = second.cookies.get("__Host-login")?.split(".") ?? [];
  assert.deepEqual([state.length, verifier.length], [43, 43]);
  assert.equal(new Set([state, verifier, otherState, otherVerifier]).size, 4);
  // GitHub に送る URL には、token との交換に使う値を入れない
  assert.ok(url.includes(state) && !url.includes(verifier));
});

test("ほかのサイトからは、ログインを始められない", async (context) => {
  const { send } = await create(context);
  // 画面と 1 文字でも違う Origin も断る
  const origins = [`${ORIGIN}/`, `${ORIGIN}:8443`, `${ORIGIN}.evil.example`, "http://screen.example", ""];
  for (const headers of [...FOREIGN_HEADERS, ...origins.map((origin) => ({ ...SCREEN_HEADERS, origin }))]) {
    const response = await send(new Request(`${ORIGIN}/api/auth/login`, { method: "POST", headers }));
    assert.equal(response.status, 403);
    assert.deepEqual(response.headers.getSetCookie(), []);
    assert.equal(await response.text(), "");
  }
});

test("このブラウザで始めたログインでなければ、GitHub に問い合わせずに断る", async (context) => {
  const { start, finish, isLoggedIn, github } = await create(context);
  const url = github.authorize(await start(new Browser()), ALLOWED);
  const missing = new URL(url);
  missing.searchParams.delete("state");
  // 最後の 2 つは、state は同じで、verifier がない
  const state = url.searchParams.get("state") ?? "";
  for (const cookie of [undefined, "", ".", ".verifier", state, `${state}.`]) {
    const browser = new Browser();
    if (cookie !== undefined) browser.cookies.set("__Host-login", cookie);
    assert.equal(await finish(browser, url), `${ORIGIN}/?login=not-started`, cookie);
    assert.equal(await finish(browser, missing), `${ORIGIN}/?login=not-started`, cookie);
    assert.equal(await isLoggedIn(browser), false, cookie);
  }

  // このブラウザで進めているログインは、ほかのログインから戻った後も続けられる
  const browser = new Browser();
  const own = github.authorize(await start(browser), ALLOWED);
  assert.equal(await finish(browser, url), `${ORIGIN}/?login=not-started`);
  assert.equal(await finish(browser, missing), `${ORIGIN}/?login=not-started`);
  assert.equal(github.requests, 0);
  assert.equal(await finish(browser, own), `${ORIGIN}/`);
});

test("同じ code と state では、もう一度ログインできない", async (context) => {
  const { start, finish, github, listSessions } = await create(context);
  captureLog(context);
  const browser = new Browser();
  const url = github.authorize(await start(browser), ALLOWED);
  const login = browser.cookies.get("__Host-login") ?? "";
  assert.equal(await finish(browser, url), `${ORIGIN}/`);
  assert.equal(await finish(browser, url), `${ORIGIN}/?login=not-started`);

  // ログイン中の Cookie を取っておいても、code は 1 回しか使えない
  const copied = new Browser();
  copied.cookies.set("__Host-login", login);
  assert.equal(await finish(copied, url), `${ORIGIN}/?login=failed`);
  assert.deepEqual(await listSessions(), [ALLOWED]);
});

test("別のログインの code を混ぜると、GitHub が断る", async (context) => {
  const { start, finish, isLoggedIn, github } = await create(context);
  captureLog(context);
  const code = github.authorize(await start(new Browser()), ALLOWED).searchParams.get("code") ?? "";
  const browser = new Browser();
  const url = github.authorize(await start(browser), ALLOWED);
  url.searchParams.set("code", code);
  assert.equal(await finish(browser, url), `${ORIGIN}/?login=failed`);
  assert.equal(await isLoggedIn(browser), false);
});

test("取り消すと、前のセッションのまま画面に戻る", async (context) => {
  const { logIn, start, finish, isLoggedIn, github } = await create(context);
  const browser = new Browser();
  await logIn(browser, ALLOWED);
  assert.equal(await finish(browser, github.deny(await start(browser))), `${ORIGIN}/?login=cancelled`);
  assert.deepEqual([...browser.cookies.keys()], ["__Host-session"]);
  assert.equal(await isLoggedIn(browser), true);
});

test("GitHub が断って戻した理由だけを、100 文字までログに書く", async (context) => {
  const { start, finish, github } = await create(context);
  const log = captureLog(context);
  for (const [error, expected] of [
    ["redirect_uri_mismatch", "redirect_uri_mismatch"],
    ["a".repeat(101), "a".repeat(100)],
    // 改行を \n に直して書く。inspect が、\ を \\ にする
    ["a\nb", "a\\\\nb"],
    // error も code もないとき
    ["", ""],
  ] as const) {
    const browser = new Browser();
    const url = github.authorize(await start(browser), ALLOWED);
    const secrets = [url.searchParams.get("code") ?? "", url.searchParams.get("state") ?? ""];
    if (error === "") url.searchParams.delete("code");
    else url.searchParams.set("error", error);
    url.searchParams.set("error_description", "description-text");

    assert.equal(await finish(browser, url), `${ORIGIN}/?login=failed`);
    assert.equal(browser.cookies.size, 0);
    const text = log().at(-1) ?? "";
    assert.ok(text.endsWith(` '"${expected}"'`), text);
    for (const secret of [...secrets, "description-text", ORIGIN]) assert.ok(secret && !text.includes(secret));
  }
  assert.equal(log().length, 4);
  assert.equal(github.requests, 0);
});

test("ログインの後に開く画面は、URL の引数で変えられない", async (context) => {
  const { start, finish, github } = await create(context);
  const browser = new Browser();
  const url = github.authorize(await start(browser), ALLOWED);
  for (const name of ["redirect_uri", "return_to", "next", "login"]) url.searchParams.set(name, "https://evil.example");
  assert.equal(await finish(browser, url), `${ORIGIN}/`);
});

test("GitHub の応答がおかしければ断り、token をログに出さない", async (context) => {
  const { start, finish, isLoggedIn, github } = await create(context);
  const log = captureLog(context);
  const replies: [string, () => Response][] = [
    [TOKEN_URL, () => new Response("gho_secret")],
    [TOKEN_URL, () => new Response("access_token=gho_secret&scope=&token_type=bearer")],
    [TOKEN_URL, () => Response.json({ token: "gho_secret" })],
    [TOKEN_URL, () => Response.json({ error: "incorrect_client_credentials" })],
    [TOKEN_URL, () => new Response("<html>", { status: 502 })],
    [TOKEN_URL, () => new Response(null, { status: 302, headers: { location: "https://evil.example" } })],
    [TOKEN_URL, () => assert.fail("接続できない")],
    [USER_URL, () => Response.json({ message: "Forbidden" }, { status: 403 })],
    [USER_URL, () => Response.json({ id: String(ALLOWED) })],
    [USER_URL, () => assert.fail("接続できない")],
  ];
  for (const [index, [url, reply]] of replies.entries()) {
    github.replies = new Map([[url, reply]]);
    const browser = new Browser();
    const callback = github.authorize(await start(browser), ALLOWED);
    assert.equal(await finish(browser, callback), `${ORIGIN}/?login=failed`, String(index));
    assert.equal(browser.cookies.size, 0, String(index));
    assert.equal(await isLoggedIn(browser), false, String(index));
    assert.equal(log().length, index + 1);
  }
  const text = log().join("\n");
  assert.match(text, /incorrect_client_credentials/);
  assert.match(text, /502/);
  assert.match(text, /接続できない/);
  // 例外の stack も出さない
  assert.doesNotMatch(text, /gho_|client-secret|\.ts/);
});

test("D1 が失敗したら、セッションの Cookie を渡さない", async (context) => {
  const { env, start, finish, github } = await create(context);
  const log = captureLog(context);
  const browser = new Browser();
  const callback = github.authorize(await start(browser), ALLOWED);
  env.DATABASE = BROKEN_DATABASE;
  assert.equal(await finish(browser, callback), `${ORIGIN}/?login=failed`);
  assert.equal(browser.cookies.size, 0);
  assert.deepEqual(log(), ["'ログインできない' 'Error: D1 につながらない'"]);
});

test("GitHub に問い合わせる直前に、ネットワークごとに回数を数える", async (context) => {
  const { env, start, finish, isLoggedIn, github } = await create(context);
  const log = captureLog(context);
  const keys: string[] = [];
  let limit = async () => ({ success: true });
  env.LOGIN_LIMITER = { limit: ({ key }) => (keys.push(key), limit()) };
  const from = (address: string) => ({ "cf-connecting-ip": address });

  // 始めただけのとき、取り消したとき、ほかのブラウザで始めたときは、数えない
  const browser = new Browser();
  await finish(browser, github.deny(await start(browser)), NOW, from("192.0.2.1"));
  const url = github.authorize(await start(browser), ALLOWED);
  await finish(new Browser(), url, NOW, from("192.0.2.1"));
  await isLoggedIn(browser);
  assert.deepEqual(keys, []);

  limit = async () => ({ success: false });
  assert.equal(await finish(browser, url, NOW, from("192.0.2.1")), `${ORIGIN}/?login=too-many-tries`);
  assert.equal(browser.cookies.size, 0);
  assert.equal(github.requests, 0);
  assert.deepEqual(log(), []);

  // 数えられなければ、ログに書いて、ログインを続ける
  limit = () => Promise.reject(new Error("数えられない"));
  const next = github.authorize(await start(browser), ALLOWED);
  assert.equal(await finish(browser, next, NOW, from("2001:db8:1:2:3::4")), `${ORIGIN}/`);
  assert.equal(await isLoggedIn(browser), true);
  assert.deepEqual(log(), ["'ログインの回数を数えられない' 'Error: 数えられない'"]);
  assert.deepEqual(keys, ["192.0.2.1", "2001:db8:1:2"]);

  // アドレスが分からなければ、空のキーでは数えずに、同じように続ける
  for (const headers of [{}, from("")]) {
    const unknown = github.authorize(await start(browser), ALLOWED);
    assert.equal(await finish(browser, unknown, NOW, headers), `${ORIGIN}/`);
    assert.equal(log().at(-1), "'ログインの回数を数えられない' '送り元のアドレスがない'");
  }
  assert.equal(keys.length, 2);
});

test("招待していない人には、セッションを作らない", async (context) => {
  const { logIn, isLoggedIn, listSessions, exec } = await create(context);
  const browser = new Browser();
  // 発行が終わっていない画像と、消した画像は、発行した画像に数えない。ほかの人の画像も数えない
  await exec(
    `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at, published_at) VALUES
     ('a', ${UNINVITED}, 'a', 'lgtm', 1, 'preparing', 0, NULL), ('b', ${UNINVITED}, 'b', 'lgtm', 1, 'deleting', 0, 0),
     ('c', ${FORMER}, 'c', 'lgtm', 1, 'published', 0, 0)`,
  );
  for (const accountId of [UNINVITED, 10]) {
    assert.equal(await logIn(browser, accountId), `${ORIGIN}/?login=not-invited`);
    assert.equal(browser.cookies.size, 0);
    assert.equal(await isLoggedIn(browser), false);
  }
  assert.deepEqual(await listSessions(), []);
  assert.equal((await exec("SELECT id FROM accounts WHERE id = 10")).length, 0);
});

test("発行した画像がある人は、発行できなくなった後もログインできる", async (context) => {
  const { logIn, isLoggedIn, listSessions, exec } = await create(context);
  for (const state of ["published", "stopped"]) {
    await exec("DELETE FROM images");
    await exec(
      `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at, published_at)
       VALUES ('a', ${FORMER}, 'a', 'lgtm', 1, '${state}', 0, 0)`,
    );
    const browser = new Browser();
    assert.equal(await logIn(browser, FORMER), `${ORIGIN}/`, state);
    assert.equal(await isLoggedIn(browser), true, state);
    assert.equal((await listSessions()).at(-1), FORMER, state);
  }
});

test("もう一度ログインすると、前のセッションは使えない", async (context) => {
  const { logIn, isLoggedIn, listSessions } = await create(context);
  const browser = new Browser();
  await logIn(browser, ALLOWED);
  const old = new Browser();
  for (const [name, value] of browser.cookies) old.cookies.set(name, value);
  assert.equal(await isLoggedIn(old), true);

  await logIn(browser, ALLOWED);
  assert.equal(await isLoggedIn(old), false);
  assert.equal(await isLoggedIn(browser), true);
  assert.deepEqual(await listSessions(), [ALLOWED]);

  // 招待していないアカウントに替えたときも、前のセッションは残さない
  await logIn(browser, UNINVITED);
  assert.equal(await isLoggedIn(browser), false);
});

test("ログインの前からあった Cookie の値は、使わない", async (context) => {
  const { logIn, isLoggedIn } = await create(context);
  const planted = new Browser();
  planted.cookies.set("__Host-session", "planted");
  const browser = new Browser();
  browser.cookies.set("__Host-session", "planted");
  await logIn(browser, ALLOWED);
  assert.equal(await isLoggedIn(browser), true);
  assert.equal(await isLoggedIn(planted), false);
});

test("セッションは 14 日で切れ、次のログインのときに行を消す", async (context) => {
  const { logIn, isLoggedIn, listSessions } = await create(context);
  const browser = new Browser();
  await logIn(browser, ALLOWED);
  assert.equal(browser.maxAges.get("__Host-session"), 14 * DAY);
  assert.equal(await isLoggedIn(browser, NOW + 14 * DAY - 1), true);
  assert.equal(await isLoggedIn(browser, NOW + 14 * DAY), false);

  await logIn(new Browser(), ALLOWED, NOW + 14 * DAY - 1);
  assert.deepEqual(await listSessions(), [ALLOWED, ALLOWED]);
  await logIn(new Browser(), ALLOWED, NOW + 14 * DAY);
  assert.deepEqual(await listSessions(), [ALLOWED, ALLOWED]);
});

test("2 つのブラウザでログインし、片方だけをログアウトする", async (context) => {
  const { logIn, isLoggedIn, send } = await create(context);
  const [browser, other] = [new Browser(), new Browser()];
  await logIn(browser, ALLOWED);
  await logIn(other, ALLOWED);
  const session = browser.cookies.get("__Host-session") ?? "";
  const logOut = (headers: Record<string, string>) =>
    send(browser.request(`${ORIGIN}/api/auth/logout`, { method: "POST", headers }));

  for (const headers of FOREIGN_HEADERS) {
    const response = await logOut(headers);
    assert.equal(response.status, 403);
    assert.deepEqual(response.headers.getSetCookie(), []);
  }
  assert.equal(await isLoggedIn(browser), true);

  assert.equal(browser.receive(await logOut(SCREEN_HEADERS)).status, 204);
  assert.equal(browser.cookies.size, 0);
  browser.cookies.set("__Host-session", session);
  assert.equal(await isLoggedIn(browser), false);
  assert.equal(await isLoggedIn(other), true);
});
