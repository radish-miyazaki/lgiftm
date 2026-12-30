import { type Answer$, Answer$Answered, Answer$Unreachable } from "./api.mjs";
import type { GifFile } from "./gif_file.ts";

const TIMEOUT_MS = 30_000;

// サーバーは、contentType で、画面からの要求かを見分ける
async function request(
  path: string,
  contentType: string,
  timeout: number,
  init: { method: string; body?: Blob },
): Promise<Answer$> {
  try {
    const response = await fetch(path, {
      ...init,
      // accept を付けると、Cloudflare が API の前で断ったときの応答も JSON になり、理由の番号を読める
      headers: { accept: "application/json", "content-type": contentType },
      // API は、ほかの URL に移さない
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    });
    return Answer$Answered(response.status, await response.text());
  } catch {
    return Answer$Unreachable();
  }
}

export function send(method: string, path: string, onAnswered: (answer: Answer$) => undefined): undefined {
  void request(path, "application/json", TIMEOUT_MS, { method }).then(onAnswered);
}

export function sendGif(
  path: string,
  gif: GifFile,
  timeoutSeconds: number,
  onAnswered: (answer: Answer$) => undefined,
): undefined {
  void request(path, "image/gif", timeoutSeconds * 1000, { method: "POST", body: gif }).then(onAnswered);
}
