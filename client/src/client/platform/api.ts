import { type Answer$, Answer$Answered, Answer$Unreachable } from "./api.mjs";
import type { GifFile } from "./gif_file.ts";

const TIMEOUT_MS = 30_000;
// 遅い回線でも、5MB を送り終えられる長さ
const GIF_TIMEOUT_MS = 120_000;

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
      headers: { "content-type": contentType },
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

export function postGif(path: string, gif: GifFile, onAnswered: (answer: Answer$) => undefined): undefined {
  void request(path, "image/gif", GIF_TIMEOUT_MS, { method: "POST", body: gif }).then(onAnswered);
}
