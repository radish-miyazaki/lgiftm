// Discord の Webhook にメッセージを送る。URL を知っていれば誰でも送れるので、エラーにも URL と応答を含めない。
const PREFIX = "https://discord.com/api/webhooks/";
const LIMIT = 2_000;
const OMITTED = "\n（長いので省略した）";
const ATTEMPTS = 3;
const SUPPRESS_EMBEDS = 4;

export type Options = {
  fetch: typeof fetch;
  wait: (milliseconds: number) => Promise<unknown>;
};

export async function send(webhook: string | undefined, content: string, { fetch, wait }: Options): Promise<void> {
  if (!webhook) throw new Error("Webhook の URL が設定されていない");
  if (!webhook.startsWith(PREFIX)) throw new Error("Webhook の URL が Discord のものではない");
  const body = JSON.stringify({
    content: content.length > LIMIT ? content.slice(0, LIMIT - OMITTED.length) + OMITTED : content,
    allowed_mentions: { parse: [] },
    flags: SUPPRESS_EMBEDS,
  });
  for (let attempt = 1; ; attempt++) {
    let reason = "接続できない";
    let canRetry = true;
    try {
      // wait=true を付けないと、保存に失敗しても成功の応答が返る
      const response = await fetch(`${webhook}?wait=true`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        body,
      });
      if (response.ok) return;
      reason = `HTTP ${response.status}`;
      canRetry = response.status === 429 || response.status >= 500;
    } catch {
      // 例外の内容には URL が含まれることがあるので、使わない
    }
    if (!canRetry || attempt === ATTEMPTS) throw new Error(`Discord に送信できなかった（${reason}）`);
    await wait(attempt * 5_000);
  }
}
