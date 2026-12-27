// 外部の API に問い合わせる。接続できないときとサーバーのエラーは 3 回まで試し、それでもだめなら例外にする。
const GITHUB = "https://api.github.com/";
const ATTEMPTS = 3;

export type Options = {
  fetch: typeof fetch;
  // GitHub の API だけに付ける
  token: string | undefined;
  wait: (milliseconds: number) => Promise<unknown>;
};
export type Api = {
  // 404 のときは undefined を返す
  get: (url: string, body?: object) => Promise<unknown>;
  // GitHub の一覧を、最後のページまで読む
  list: (path: string) => Promise<unknown[]>;
};

export function createApi({ fetch, token, wait }: Options): Api {
  async function request(url: string, body?: object): Promise<Response | undefined> {
    const headers: Record<string, string> = body ? { "content-type": "application/json" } : {};
    if (token && url.startsWith(GITHUB)) headers["authorization"] = `Bearer ${token}`;
    for (let attempt = 1; ; attempt++) {
      let reason: string;
      let canRetry = true;
      try {
        const response = await fetch(url, {
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(20_000),
          ...(body && { method: "POST", body: JSON.stringify(body) }),
        });
        if (response.ok) return response;
        if (response.status === 404) return undefined;
        reason = `HTTP ${response.status}`;
        // 権限の不足や回数の制限は、すぐにやり直しても変わらない
        canRetry = response.status >= 500;
      } catch (error) {
        reason = String(error);
      }
      if (!canRetry || attempt === ATTEMPTS) throw new Error(`${url}: ${reason}`);
      await wait(attempt * 2_000);
    }
  }

  async function readPages(path: string): Promise<unknown[]> {
    const items: unknown[] = [];
    let url: string | undefined = GITHUB + path;
    while (url !== undefined) {
      const response = await request(url);
      const page: unknown = await response?.json();
      if (!response || !Array.isArray(page)) throw new Error(`${url}: 一覧ではない`);
      items.push(...page);
      const next: string | undefined = /<([^>]+)>; rel="next"/.exec(response.headers.get("link") ?? "")?.[1];
      if (next !== undefined && !next.startsWith(GITHUB)) throw new Error(`${url}: 次のページの URL が違う`);
      url = next;
    }
    return items;
  }

  // 同じ一覧を何度も取得しない。認証なしの GitHub の API は、1 時間に 60 回までしか使えない
  const lists = new Map<string, Promise<unknown[]>>();
  function list(path: string): Promise<unknown[]> {
    const items = lists.get(path) ?? readPages(path);
    lists.set(path, items);
    return items;
  }

  return { get: async (url, body) => (await request(url, body))?.json(), list };
}
