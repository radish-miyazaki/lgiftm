// 見つかった脆弱性を、重大度と除外の設定で判定する。
const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];
// severity が undefined なら、重大度がわからない
export type Finding = { ids: string[]; severity: Severity | undefined };
export type Exclusion = { id: string; expires: string };

export function toSeverity(value: unknown): Severity | undefined {
  const name = String(value).toLowerCase();
  return SEVERITIES.find((severity) => severity === (name === "moderate" ? "medium" : name));
}

export function highest(severities: (Severity | undefined)[]): Severity | undefined {
  return SEVERITIES.findLast((severity) => severities.includes(severity));
}

// 重大度がわからないときは、High 以上として扱う
export const isSerious = ({ severity }: Finding) => severity !== "low" && severity !== "medium";

// 同じ脆弱性が別の ID でも登録されているので、ID が重なるものを 1 つにまとめる
export function merge(findings: Finding[]): Finding[] {
  let merged: Finding[] = [];
  for (const finding of findings) {
    const same = merged.filter(({ ids }) => ids.some((id) => finding.ids.includes(id)));
    const all = [...same, finding];
    merged = merged.filter((other) => !same.includes(other));
    merged.push({
      ids: [...new Set(all.flatMap(({ ids }) => ids))],
      severity: highest(all.map(({ severity }) => severity)),
    });
  }
  return merged;
}

export function compare(a: number[], b: number[]): number {
  const index = a.findIndex((part, i) => part !== (b[i] ?? 0));
  if (index !== -1) return a[index]! - (b[index] ?? 0);
  return b.slice(a.length).some((part) => part > 0) ? -1 : 0;
}

// 影響するバージョンの範囲は書き方がそろっていないので、修正済みのバージョンだけを使う。
// 影響がないと言い切れないときは true を返す。修正済みのバージョンを読み取れなければ undefined を返す
export function isAffected(version: string, patched: string[]): boolean | undefined {
  const texts = patched
    .flatMap((text) => text.replace(/>=\s*/g, "").split(/[\s,]+|\band\b/))
    .filter((text) => text !== "");
  const fixed = texts.map((text) => /^v?(\d+(?:\.\d+)*)$/.exec(text)?.[1]?.split(".").map(Number));
  if (fixed.includes(undefined)) return undefined;
  const parts = version.split(".").map(Number);
  const versions = (fixed as number[][]).sort(compare);
  const latest = versions.findLast(([major]) => major === parts[0]) ?? versions.at(-1);
  return latest === undefined || compare(parts, latest) < 0;
}

const DAY = 86_400_000;
const MAX_DAYS = 30;

// 除外の変更は単独の PR にするので、期限切れや不要な除外をすべて失敗にすると、直す PR も消す PR も通らない。
// そこで、期限が切れた除外は無効にするだけにする。脆弱性が残っていれば失敗し、直っていれば失敗しない
export function readExclusions(exclusions: Exclusion[], today: Date): { ids: string[]; problems: string[] } {
  const ids: string[] = [];
  const problems: string[] = [];
  const start = Date.parse(today.toISOString().slice(0, 10));
  for (const { id, expires } of exclusions) {
    const days = /^\d{4}-\d{2}-\d{2}$/.test(expires) ? (Date.parse(expires) - start) / DAY : NaN;
    if (!/^[A-Z]+-[\w-]+$/.test(id) || Number.isNaN(days)) problems.push(`${id}: ID か期限の書き方が違う`);
    else if (days > MAX_DAYS) problems.push(`${id}: 期限が ${MAX_DAYS} 日より先`);
    else if (days >= 0) ids.push(id);
  }
  return { ids, problems };
}
