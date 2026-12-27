// 対象ごとに決めたデータベースで、脆弱性を調べる。
import type { Api } from "./api.ts";
import { highest, isAffected, merge, toSeverity, type Finding, type Severity } from "./judge.ts";
import type { Label, Target } from "./versions.ts";

type Source = (target: Target, api: Api) => Promise<Finding[]>;
type Fields = Record<string, unknown>;

function fields(value: unknown): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("応答の形が違う");
  return value as Fields;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("応答の形が違う");
  return value;
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("応答の形が違う");
  return value;
}

// CVE の公式の記録にある重大度。記録がなければ undefined を返す
async function severityOfCve(id: string, api: Api): Promise<Severity | undefined> {
  const record = await api.get(`https://cveawg.mitre.org/api/cve/${id}`);
  if (record === undefined) return undefined;
  const { cna, adp = [] } = fields(fields(record)["containers"]);
  const metrics = [cna, ...list(adp)].flatMap((container) => list(fields(container)["metrics"] ?? []));
  const scores = metrics.flatMap((metric) => Object.values(fields(metric)));
  return highest(scores.map((score) => toSeverity((score as Fields | null)?.["baseSeverity"])));
}

const osv =
  (ecosystem: string): Source =>
  async ({ name, version }, api) => {
    const findings: Finding[] = [];
    let page: string | undefined;
    do {
      const query = { package: { ecosystem, name }, version, ...(page !== undefined && { page_token: page }) };
      const {
        vulns = [],
        next_page_token: next,
        ...others
      } = fields(await api.get("https://api.osv.dev/v1/query", query));
      if (Object.keys(others).length > 0) throw new Error("応答の形が違う");
      for (const record of list(vulns).map(fields)) {
        if (record["withdrawn"] !== undefined) continue;
        findings.push({
          ids: [record["id"], ...list(record["aliases"] ?? [])].map(text),
          severity: toSeverity(fields(record["database_specific"] ?? {})["severity"]),
        });
      }
      page = next === undefined || next === "" ? undefined : text(next);
    } while (page !== undefined);
    return Promise.all(
      merge(findings).map(async ({ ids, severity }) => {
        if (severity) return { ids, severity };
        const cves = ids.filter((id) => /^CVE-\d+-\d+$/.test(id));
        return { ids, severity: highest(await Promise.all(cves.map((id) => severityOfCve(id, api)))) };
      }),
    );
  };

const advisoryIds = (advisory: Fields) => [advisory["ghsa_id"], advisory["cve_id"] ?? []].flat().map(text);

// OSV には、載っていない脆弱性と、直した後のバージョンでも見つかる脆弱性があるため、開発元の情報を使う
const repository =
  (path: string, names: string[]): Source =>
  async ({ version }, api) => {
    const advisories = await api.list(`repos/${path}/security-advisories?state=published&per_page=100`);
    if (advisories.length === 0) throw new Error("公開された情報がない");
    return advisories.map(fields).flatMap((advisory) => {
      const packages = list(advisory["vulnerabilities"])
        .map(fields)
        .filter((entry) => names.includes(text(fields(entry["package"])["name"] ?? "")));
      const patched = packages.map((entry) => text(entry["patched_versions"] ?? ""));
      const affected = packages.length === 0 ? undefined : isAffected(version, patched);
      if (affected === false) return [];
      return [{ ids: advisoryIds(advisory), severity: affected ? toSeverity(advisory["severity"]) : undefined }];
    });
  };

// OSV は、GitHub Actions をバージョンで照合できない
const actions: Source = async ({ name, version, commit }, api) => {
  if (commit !== undefined) {
    const tagged = await api.get(`https://api.github.com/repos/${name}/commits/v${version}`);
    if (tagged === undefined || fields(tagged)["sha"] !== commit) throw new Error("コメントのバージョンと SHA が違う");
  }
  const advisories = await api.list(`advisories?ecosystem=actions&per_page=100&affects=${name}@${version}`);
  return advisories.map(fields).map((advisory) => ({
    ids: advisoryIds(advisory),
    severity: toSeverity(advisory["severity"]),
  }));
};

export const SOURCES: Record<Label, Source> = {
  npm: osv("npm"),
  Hex: osv("Hex"),
  Node: osv("Bitnami"),
  pnpm: osv("npm"),
  Erlang: repository("erlang/otp", ["OTP"]),
  Gleam: repository("gleam-lang/gleam", ["gleam.run/gleam", "gleam", ""]),
  mise: repository("jdx/mise", ["mise", "jdx/mise", ""]),
  "GitHub Actions": actions,
};

// High 以上の脆弱性がある古いバージョン。見つからなければ、調べる先が対応していないか、調べ方が合っていない
export const KNOWN: Target[] = [
  { label: "npm", name: "lodash", version: "4.17.20" },
  { label: "Hex", name: "phoenix", version: "1.7.0" },
  { label: "Node", name: "node", version: "26.12.0" },
  { label: "pnpm", name: "pnpm", version: "8.0.0" },
  { label: "Erlang", name: "erlang", version: "29.1.2" },
  { label: "Gleam", name: "gleam", version: "1.17.0" },
  { label: "mise", name: "mise", version: "2026.12.16" },
  { label: "GitHub Actions", name: "tj-actions/changed-files", version: "44.0.0" },
];
