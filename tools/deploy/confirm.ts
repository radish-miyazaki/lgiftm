// デプロイした Worker に要求を送り、期待したバージョンが応答するかと、公開中の画像を読めるかを確かめる。
import { createHash } from "node:crypto";
import type { Worker } from "./build.ts";
import type { Options as DeployOptions } from "./deploy.ts";

// 確かめる要求の送り先と、付ける合言葉を選ぶ
export function chooseTarget(
  { mode, host }: Pick<Worker, "mode" | "host">,
  env: { STAGING_KEY?: string | undefined },
): Pick<Options, "origin" | "key"> {
  const origin = `https://${host}`;
  if (mode === "production") return { origin, key: undefined };
  if (!env.STAGING_KEY) throw new Error("環境変数 STAGING_KEY がない");
  return { origin, key: env.STAGING_KEY };
}

// 画像の Worker のデプロイで読む画像。公開したままにしておく
export type Sample = { id: string; sha256: string };

const SAMPLES: Record<Worker["mode"], Sample | undefined> = {
  staging: {
    id: "nclxtwkrhnqh4w2mgbyx10if22",
    sha256: "6171f94216297179a7d925f99557fbb84493768f71e51b10612ba47467f5cba0",
  },
  // 画像がまだ 1 枚もない
  production: undefined,
};

export const chooseSample = ({ kind, mode }: Pick<Worker, "kind" | "mode">): Sample | undefined =>
  kind === "image" ? SAMPLES[mode] : undefined;

export type Options = {
  origin: string;
  worker: Pick<Worker, "name" | "kind">;
  // staging を確かめる要求に付ける合言葉
  key: string | undefined;
  fetch: typeof fetch;
  wait: (milliseconds: number) => Promise<unknown>;
};

type Version = { id: string; commit?: string };

const ATTEMPTS = 12;
const INTERVAL = 5_000;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

// 画像の Worker では、画像の ID にならない path を呼び、404 の応答に付いた ID を見る
const PATHS = { api: "/api/version", image: `/i/${"X".repeat(26)}.gif` };

// 違う所があれば、その説明を返す
async function compare(response: Response, kind: Worker["kind"], expected: Version): Promise<string | undefined> {
  if (response.status !== (kind === "api" ? 200 : 404)) return `HTTP ${response.status}`;
  const body: unknown = kind === "api" ? await response.json() : { id: response.headers.get("x-version") };
  // バージョンの指定が効かないと、前のバージョンが応答する
  if (!isObject(body) || body["id"] !== expected.id) return "違うバージョンが応答した";
  if (kind === "api" && expected.commit !== undefined && body["commit"] !== expected.commit) return "commit が違う";
  return undefined;
}

// 割合に関係なく、指定したバージョンを呼ぶヘッダーの値
const pin = (name: string, id: string) => `${name}="${id}"`;

function send({ origin, key, fetch }: Options, path: string, timeout: number, override?: string): Promise<Response> {
  const headers: Record<string, string> = { "user-agent": "lgiftm-deploy" };
  if (key) headers["x-lgiftm-staging-key"] = key;
  if (override) headers["cloudflare-workers-version-overrides"] = override;
  return fetch(new URL(path, origin), {
    headers,
    // 合言葉を、ほかの URL に送らない
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
  });
}

// デプロイの反映には時間がかかるので、期待したバージョンの応答になるまで繰り返す。check は、違う所があれば、その説明を返す。
// Error を返したときは、最後まで続いた場合に、その文のまま失敗にする
async function repeat(wait: Options["wait"], check: () => Promise<string | Error | undefined>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const problem = await check().catch(() => "応答を読み取れない");
    if (problem === undefined) return;
    if (attempt === ATTEMPTS) {
      throw problem instanceof Error ? problem : new Error(`期待したバージョンを確かめられない（${problem}）`);
    }
    await wait(INTERVAL);
  }
}

export function createConfirm(options: Options): DeployOptions["confirm"] {
  const { name, kind } = options.worker;
  return (expected, how) =>
    repeat(options.wait, async () => {
      const override = how === "direct" ? pin(name, expected.id) : undefined;
      return compare(await send(options, PATHS[kind], 10_000, override), kind, expected);
    });
}

// 期待したバージョンから、404 か、中身の違う画像が返ったら、1 回で失敗にする。ほかの失敗は、一時的なことがあるので読み直す
export function createConfirmImage(options: Options, sample: Sample): NonNullable<DeployOptions["confirmImage"]> {
  return async (id) => {
    let status = 0;
    let hash = "";
    await repeat(options.wait, async () => {
      const response = await send(options, `/i/${sample.id}.gif`, 30_000, pin(options.worker.name, id));
      if (response.headers.get("x-version") !== id) {
        return response.ok ? "違うバージョンが応答した" : `HTTP ${response.status}`;
      }
      status = response.status;
      if (status === 404) return undefined;
      if (status !== 200) return new Error(`確認用の画像を読めない（HTTP ${status}）`);
      const body = await response.arrayBuffer().catch(() => undefined);
      if (!body) return new Error("確認用の画像を最後まで読めない");
      hash = createHash("sha256").update(new Uint8Array(body)).digest("hex");
      return undefined;
    });
    if (status === 404) throw new Error("確認用の画像がない（HTTP 404）");
    if (hash !== sample.sha256) throw new Error(`確認用の画像の中身が違う（SHA-256 は ${hash}）`);
  };
}
