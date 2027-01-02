// staging で GIF を 1 枚発行し、表示、削除、404 までを確かめる。
// 要求のヘッダーには秘密の値が入り、例外の文にも入ることがあるので、ログには、決めた文と HTTP の番号だけを出す。
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { STAGING } from "../../hosts.ts";
import type { Worker } from "./build.ts";
import { CfError } from "./cf.ts";
import { begin, type Block, BLOCKS, clean, type Query, readBlocks } from "./trial-database.ts";

// ビルドの設定を間違えても、本番には何も送らないように、送り先は staging の値だけにする
const DATABASE = "8e0c2928-c313-4633-a3aa-872bf522f08f";
const SCREEN = `https://${STAGING.screen}`;
const IMAGES = `https://${STAGING.image}/i/`;
const IMAGE_FILE = /^([a-z0-9]{26})\.gif$/;

// 画面の書き出しと同じ関数で作った、16×16 で 2 コマの GIF
export const GIF = Uint8Array.fromBase64(
  "R0lGODlhEAAQAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQFMgAAACwAAAAAEAAQAIEAAAAAAAAAAAAAAAACDoyPqcvtD6OctNqLsz4FACH5BAUyAAAA" +
    "LAAAAAAQABAAgQAAAP///wAAAAAAAAIOjI+py+0Po5y02ouzPgUAOw==",
);

// 発行できなかった理由の名前のうち、ログに出してよいもの。知らない名前は、出さない
const REASONS = new Set<string>([
  ...BLOCKS,
  ...["invalid-request", "not-logged-in", "too-large", "invalid-gif", "running", "key-used", "failed"],
]);

const DATABASE_ATTEMPTS = 3;
const DATABASE_INTERVAL = 2_000;
// 新しいバージョンが、続けて何回応答したら、切り替わったとみなすか
const STREAK = 4;
const INTERVAL = 5_000;
// Worker の中の失敗か、混み合っているときに、次の要求まで空ける時間。止まった発行が終わるのも、この間に待つ
const LONG_INTERVAL = 25_000;
const TIMEOUT = 60_000;
// run を始めてから、要求を送ってよい時間
const LIMIT = 360_000;

// 文をそのままログに出してよい失敗
class Failure extends Error {}

// unverified は、いまの設定では API が発行を断るか、途中で違うバージョンが応答して、新しいバージョンを確かめられなかったこと
export type Outcome = "verified" | "unverified" | "failed";

export type Trial = {
  // Worker を変える前に呼ぶ。unverified のときは、前回の残りだけを片付け、アカウントとセッションは作らない
  prepare: () => Promise<"ready" | "unverified" | "failed">;
  // id は、100% でデプロイしたバージョン
  run: (id: string) => Promise<Outcome>;
  // 片付けられなければ false を返す。次の prepare も、同じ片付けをする
  clean: () => Promise<boolean>;
};

export type Options = {
  // staging を開くための値
  key: string | undefined;
  // database は D1 の ID
  createQuery: (database: string) => Query;
  fetch: typeof fetch;
  wait: (milliseconds: number) => Promise<unknown>;
  // 今の時刻（ミリ秒）
  now: () => number;
  log: (message: string) => void;
};

type Answer = { status: number; headers: Headers; body: Uint8Array };
// done がなければ、after だけ待ってやり直す
type Step<T> = { done: T } | { problem: string; after: number };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function readJson({ body }: Answer): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(body));
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
}

const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("base64url");

// 一時的なことのある失敗なら、やり直し方を返す
function retry(answer: Answer | undefined): { problem: string; after: number } | undefined {
  if (!answer) return { problem: "応答が届かない", after: LONG_INTERVAL };
  const { status } = answer;
  if (status !== 429 && status < 500) return undefined;
  return { problem: `HTTP ${status}`, after: status === 429 || status === 500 ? LONG_INTERVAL : INTERVAL };
}

// staging の API の Worker でなければ、undefined を返す
export function createTrial(
  worker: Pick<Worker, "mode" | "kind" | "host" | "database">,
  { key, createQuery, fetch, wait, now, log }: Options,
): Trial | undefined {
  if (worker.mode !== "staging" || worker.kind !== "api") return undefined;
  if (worker.database !== DATABASE || worker.host !== STAGING.screen) {
    throw new Error("発行を試す先が、staging ではない");
  }
  if (key === undefined) throw new Error("staging を開くための値がない");
  const query = createQuery(DATABASE);
  const common = { "user-agent": "lgiftm-deploy", "x-lgiftm-staging-key": key };
  let session: string | undefined;

  async function withRetry<T>(run: () => Promise<T>, deadline = Infinity): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await run();
      } catch (error) {
        if (attempt === DATABASE_ATTEMPTS || now() + DATABASE_INTERVAL >= deadline) {
          throw new Failure(error instanceof CfError ? error.message : "D1 を読み書きできない");
        }
        await wait(DATABASE_INTERVAL);
      }
    }
  }

  // 応答を最後まで読めなければ、undefined を返す
  async function send(url: string, timeout: number, init: RequestInit = {}): Promise<Answer | undefined> {
    try {
      const response = await fetch(url, {
        ...init,
        headers: { ...common, ...init.headers },
        // ヘッダーの値を、ほかの URL に送らない
        redirect: "manual",
        signal: AbortSignal.timeout(timeout),
      });
      const { status, headers } = response;
      return { status, headers, body: new Uint8Array(await response.arrayBuffer()) };
    } catch {
      return undefined;
    }
  }

  // 画面のスクリプトと同じ形の要求
  const sendFromScreen = (
    path: string,
    timeout: number,
    method: string,
    type: string,
    body?: Uint8Array<ArrayBuffer>,
  ) =>
    send(`${SCREEN}${path}`, timeout, {
      method,
      headers: { origin: SCREEN, "content-type": type, cookie: `__Host-session=${session}` },
      ...(body && { body }),
    });

  // step には、1 回の要求を待ってよい時間を渡す
  async function repeat<T>(name: string, deadline: number, step: (timeout: number) => Promise<Step<T>>): Promise<T> {
    let last: { problem: string; after: number } | undefined;
    for (;;) {
      if (now() + (last?.after ?? 0) >= deadline) {
        throw new Failure(`${name}が、時間内に終わらない${last ? `（${last.problem}）` : ""}`);
      }
      if (last) await wait(last.after);
      const result = await step(Math.max(0, Math.min(TIMEOUT, deadline - now())));
      if ("done" in result) return result.done;
      last = result;
    }
  }

  // 応答したバージョンの ID
  async function readVersion(timeout: number): Promise<Step<unknown>> {
    const answer = await send(`${SCREEN}/api/version`, timeout);
    if (answer?.status !== 200)
      return { problem: answer ? `HTTP ${answer.status}` : "応答が届かない", after: INTERVAL };
    return { done: readJson(answer)["id"] };
  }

  // 切り替えは、全部の場所で同時には終わらない
  async function settle(id: string, deadline: number): Promise<void> {
    let streak = 0;
    await repeat("バージョンの切り替え", deadline, async (timeout) => {
      const version = await readVersion(timeout);
      const isNew = "done" in version && version.done === id;
      streak = isNew ? streak + 1 : 0;
      if (streak === STREAK) return { done: undefined };
      return { problem: "done" in version ? "前のバージョンが応答した" : version.problem, after: INTERVAL };
    });
  }

  // previous は、断られる前の失敗
  const logBlocked = (blocks: Block[], previous = "") =>
    log(
      `いまの設定では発行が断られるので、確かめられない（${blocks.join("、")}${previous && `。直前は ${previous}`}）`,
    );

  // 発行した画像の ID を返す。いまの設定で断られたなら undefined を返す
  async function publish(deadline: number): Promise<string | undefined> {
    // やり直しても 2 枚にならないように、同じ番号を使う
    const path = `/api/images?key=${randomUUID()}&phrase=lgtm`;
    // 何度か失敗した番号は key-used になるので、その前の失敗も失敗の文に入れる
    let previous = "";
    let isSentAgain = false;
    return repeat("発行", deadline, async (timeout) => {
      const answer = await sendFromScreen(path, timeout, "POST", "image/gif", GIF);
      if (answer?.status === 200) {
        const url = String(readJson(answer)["url"]);
        const [, id] = (url.startsWith(IMAGES) && IMAGE_FILE.exec(url.slice(IMAGES.length))) || [];
        if (!id) throw new Failure("発行の応答に、staging の画像の URL がない");
        return { done: id };
      }
      const error = answer && readJson(answer)["error"];
      if (error === "running") return { problem: "発行中", after: LONG_INTERVAL };
      const block = BLOCKS.find((name) => name === error);
      const reason = typeof error === "string" && REASONS.has(error) ? `、${error}` : "";
      if (block && !isSentAgain) {
        const blocks = await withRetry(() => readBlocks(query, GIF.length), deadline);
        if (blocks.includes(block)) {
          logBlocked([block], previous);
          return { done: undefined };
        }
        // 断られてから D1 を読むまでに、容量が空くか、停止の期限が過ぎることがある。もう一度断られたら、不具合とみなす
        isSentAgain = true;
        previous = `HTTP ${answer?.status}${reason}`;
        return { problem: previous, after: INTERVAL };
      }
      const problem = block ? undefined : retry(answer);
      if (problem) {
        previous = problem.problem;
        return problem;
      }
      throw new Failure(`発行できない（HTTP ${answer?.status}${reason}${previous && `。直前は ${previous}`}）`);
    });
  }

  const readImage = (name: string, id: string, deadline: number): Promise<Answer> =>
    repeat(name, deadline, async (timeout) => {
      const answer = await send(`${IMAGES}${id}.gif`, timeout);
      return retry(answer) ?? { done: answer! };
    });

  async function checkShown(id: string, deadline: number): Promise<void> {
    const { status, body } = await readImage("画像の表示", id, deadline);
    if (status !== 200) throw new Failure(`発行した画像を読めない（HTTP ${status}）`);
    if (sha256(body) !== sha256(GIF)) throw new Failure("発行した画像の中身が、送った GIF と違う");
  }

  async function remove(id: string, deadline: number): Promise<void> {
    await repeat("削除", deadline, async (timeout) => {
      const answer = await sendFromScreen(`/api/images/${id}`, timeout, "DELETE", "application/json");
      if (answer?.status === 204) return { done: undefined };
      // 202 は、消し終えていない bucket があること
      const problem = answer?.status === 202 ? { problem: "HTTP 202", after: INTERVAL } : retry(answer);
      if (problem) return problem;
      throw new Failure(`削除できない（HTTP ${answer?.status}）`);
    });
  }

  async function checkGone(id: string, deadline: number): Promise<void> {
    const { status, headers } = await readImage("削除の後の表示", id, deadline);
    if (status !== 404) throw new Failure(`削除した画像が 404 にならない（HTTP ${status}）`);
    if (headers.get("cache-control") !== "no-store") throw new Failure("404 の応答に no-store がない");
  }

  async function runAll(id: string): Promise<Outcome> {
    if (session === undefined) throw new Failure("準備をしていない");
    const deadline = now() + LIMIT;
    await settle(id, deadline);
    const image = await publish(deadline);
    if (image === undefined) return "unverified";
    log("発行した");
    await checkShown(image, deadline);
    log("発行した画像を読んだ");
    await remove(image, deadline);
    await checkGone(image, deadline);
    log("削除して、404 になった");
    // 切り替えの途中で、前のバージョンが応答することがある。新しいバージョンの不具合とは言えないので、失敗にはしない
    const version = await repeat("バージョンの確認", deadline, readVersion);
    if (version === id) return "verified";
    log("最後に違うバージョンが応答したので、新しいバージョンを確かめたことにならない");
    return "unverified";
  }

  // 例外の文は、自分で決めたものだけを出す
  const fail = (name: string, error: unknown) =>
    log(`${name}: ${error instanceof Failure ? error.message : "予想していない失敗"}`);

  return {
    async prepare() {
      try {
        const blocks = await withRetry(() => readBlocks(query, GIF.length));
        if (blocks.length > 0) {
          logBlocked(blocks);
          await withRetry(() => clean(query));
          return "unverified";
        }
        const value = randomBytes(32).toString("base64url");
        await withRetry(() => begin(query, sha256(value)));
        session = value;
        return "ready";
      } catch (error) {
        fail("発行を試す準備に失敗した", error);
        return "failed";
      }
    },
    async run(id) {
      try {
        return await runAll(id);
      } catch (error) {
        fail("発行の確認に失敗した", error);
        return "failed";
      }
    },
    async clean() {
      try {
        await withRetry(() => clean(query));
        return true;
      } catch (error) {
        fail("発行を試した後の片付けに失敗した", error);
        return false;
      }
    },
  };
}
