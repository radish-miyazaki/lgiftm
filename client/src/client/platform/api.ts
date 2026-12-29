import { type Answer$, Answer$Answered, Answer$Unreachable } from "./api.mjs";

const TIMEOUT_MS = 30_000;

async function request(method: string, path: string): Promise<Answer$> {
  try {
    const response = await fetch(path, {
      method,
      // サーバーは、このヘッダーで、画面からの要求かを見分ける
      headers: { "content-type": "application/json" },
      // API は、ほかの URL に移さない
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return Answer$Answered(response.status, await response.text());
  } catch {
    return Answer$Unreachable();
  }
}

export function send(method: string, path: string, onAnswered: (answer: Answer$) => undefined): undefined {
  void request(method, path).then(onAnswered);
}
