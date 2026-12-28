// デプロイした Worker に要求を送り、期待したバージョンが応答するかを確かめる。
import type { Worker } from "./build.ts";
import type { Options as DeployOptions } from "./deploy.ts";

// 確かめる要求の送り先と、付ける合言葉を選ぶ。WORKER_ORIGIN は、API だけで使う
export function chooseTarget(
  { kind, mode, host }: Pick<Worker, "kind" | "mode" | "host">,
  env: { WORKER_ORIGIN?: string | undefined; STAGING_KEY?: string | undefined },
): Pick<Options, "origin" | "key"> {
  if (kind === "api" && env.WORKER_ORIGIN) return { origin: env.WORKER_ORIGIN, key: undefined };
  const origin = `https://${host}`;
  if (mode === "production") return { origin, key: undefined };
  if (!env.STAGING_KEY) throw new Error("環境変数 STAGING_KEY がない");
  return { origin, key: env.STAGING_KEY };
}

export type Options = {
  // 公開したくないので、エラーに含めない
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

export function createConfirm({ origin, worker, key, fetch, wait }: Options): DeployOptions["confirm"] {
  async function check(expected: Version, how: "direct" | "public"): Promise<string | undefined> {
    const headers: Record<string, string> = { "user-agent": "lgiftm-deploy" };
    if (key) headers["x-lgiftm-staging-key"] = key;
    if (how === "direct") headers["cloudflare-workers-version-overrides"] = `${worker.name}="${expected.id}"`;
    try {
      const response = await fetch(new URL(PATHS[worker.kind], origin), {
        headers,
        // 合言葉を、ほかの URL に送らない
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      return await compare(response, worker.kind, expected);
    } catch {
      return "応答を読み取れない";
    }
  }
  // デプロイの反映には時間がかかるので、期待した応答になるまで繰り返す
  return async (expected, how) => {
    for (let attempt = 1; ; attempt++) {
      const problem = await check(expected, how);
      if (problem === undefined) return;
      if (attempt === ATTEMPTS) throw new Error(`期待したバージョンを確かめられない（${problem}）`);
      await wait(INTERVAL);
    }
  };
}
