// 脆弱性のチェックから一時的に除外するもの。期限は最長 30 日で、その日まで有効。変更は単独の PR にする。
//   { id: "CVE-2000-0001", expires: "2000-01-31" }
import type { Exclusion } from "./judge.ts";

export const EXCLUSIONS: Exclusion[] = [];
