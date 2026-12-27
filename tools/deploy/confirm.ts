// デプロイした Worker に要求を送り、期待したバージョンが応答するかを確かめる。
import type { Options as DeployOptions } from "./deploy.ts";

export type Options = {
  // 公開したくないので、エラーに含めない
  origin: string;
  worker: string;
  fetch: typeof fetch;
  wait: (milliseconds: number) => Promise<unknown>;
};

const ATTEMPTS = 12;
const INTERVAL = 5_000;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export function createConfirm({ origin, worker, fetch, wait }: Options): DeployOptions["confirm"] {
  async function check(
    expected: { id: string; commit?: string },
    how: "direct" | "public",
  ): Promise<string | undefined> {
    const headers: Record<string, string> = { "user-agent": "lgiftm-deploy" };
    if (how === "direct") headers["cloudflare-workers-version-overrides"] = `${worker}="${expected.id}"`;
    try {
      const response = await fetch(new URL("/api/version", origin), {
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status !== 200) return `HTTP ${response.status}`;
      const body: unknown = await response.json();
      // バージョンの指定が効かないと、前のバージョンが 200 を返す
      if (!isObject(body) || body["id"] !== expected.id) return "違うバージョンが応答した";
      if (expected.commit !== undefined && body["commit"] !== expected.commit) return "commit が違う";
      return undefined;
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
