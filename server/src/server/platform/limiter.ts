import { type Decision$, Decision$Allowed, Decision$Exceeded, Decision$Unknown } from "./limiter.mjs";

// RateLimit のうち、使うものだけ
export type Limiter = { limit(options: { key: string }): Promise<{ success: boolean }> };

export async function count(limiter: Limiter, key: string): Promise<Decision$> {
  try {
    const { success } = await limiter.limit({ key });
    return success ? Decision$Allowed() : Decision$Exceeded();
  } catch (error) {
    // stack には内部のパスが入るので、渡さない
    return Decision$Unknown(String(error));
  }
}
