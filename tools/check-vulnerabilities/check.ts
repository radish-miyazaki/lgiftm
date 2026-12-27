// 全部の対象を調べて、結果をまとめる。
import { createApi, type Options } from "./api.ts";
import { isSerious, readExclusions, type Exclusion, type Finding } from "./judge.ts";
import { KNOWN, SOURCES } from "./sources.ts";
import type { Label, Target } from "./versions.ts";

// details には公開しない内容が入る。--details を付けたときだけ表示する
type Result = { name: string; status: "成功" | "対応が必要" | "調べられなかった"; details: string[] };

const show = ({ ids, severity }: Finding) => `${severity ?? "重大度が不明"} ${ids.join(" ")}`;

export async function checkVulnerabilities(
  { targets, unread }: { targets: Target[]; unread: string[] },
  exclusions: Exclusion[],
  today: Date,
  options: Options,
): Promise<Result[]> {
  const api = createApi(options);
  const excluded = readExclusions(exclusions, today);
  const used = new Set<string>();

  async function checkTarget(target: Target): Promise<{ isOk: boolean; details: string[] }> {
    const findings = await SOURCES[target.label](target, api);
    const serious = findings.filter(isSerious);
    const remaining = serious.filter(({ ids }) => {
      const matched = ids.filter((id) => excluded.ids.includes(id));
      for (const id of matched) used.add(id);
      return matched.length === 0;
    });
    const details = findings.map((finding) => {
      const note = serious.includes(finding) && !remaining.includes(finding) ? "（除外中）" : "";
      return `${target.name} ${target.version}: ${show(finding)}${note}`;
    });
    return { isOk: remaining.length === 0, details };
  }

  async function checkLabel(label: Label): Promise<Result> {
    const own = targets.filter((target) => target.label === label);
    const name = `${label}（${own.length} 件）`;
    try {
      if (own.length === 0) throw new Error("対象が 1 つも見つからない");
      const known = KNOWN.filter((target) => target.label === label);
      const old = await Promise.all(known.map((target) => SOURCES[label](target, api)));
      if (old.length === 0 || !old.every((findings) => findings.some((f) => f.severity && isSerious(f)))) {
        throw new Error("脆弱性がある古いバージョンを調べても、見つからない");
      }
      const results = await Promise.all(own.map(checkTarget));
      const status = results.every(({ isOk }) => isOk) ? "成功" : "対応が必要";
      return { name, status, details: results.flatMap(({ details }) => details) };
    } catch (error) {
      return { name, status: "調べられなかった", details: [String(error)] };
    }
  }

  const results = await Promise.all((Object.keys(SOURCES) as Label[]).map(checkLabel));
  results.unshift({
    name: "バージョンの読み取り",
    status: unread.length === 0 ? "成功" : "調べられなかった",
    details: unread,
  });
  const unused = excluded.ids.filter((id) => !used.has(id)).map((id) => `${id}: 使われていない除外`);
  results.push({
    name: `除外（${exclusions.length} 件）`,
    status: excluded.problems.length === 0 ? "成功" : "対応が必要",
    details: [...excluded.problems, ...unused],
  });
  return results;
}

export const EXCLUSIONS_PATH = "tools/check-vulnerabilities/exclusions.ts";

// 除外の変更は、ほかの変更に紛れないように単独の PR にする
export const isMixed = (changed: string[]) => changed.includes(EXCLUSIONS_PATH) && changed.length > 1;
