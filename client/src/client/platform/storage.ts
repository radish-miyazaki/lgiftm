import { type Mark$, Mark$Marked, Mark$NotMarked, Mark$Unavailable } from "./storage.mjs";

// 使えないブラウザでは、localStorage を読むだけで例外が出る
export function read(name: string): Mark$ {
  try {
    return localStorage.getItem(name) === null ? Mark$NotMarked() : Mark$Marked();
  } catch {
    return Mark$Unavailable();
  }
}

export function write(name: string): undefined {
  try {
    localStorage.setItem(name, "1");
  } catch {}
}

export function remove(name: string): undefined {
  try {
    localStorage.removeItem(name);
  } catch {}
}
