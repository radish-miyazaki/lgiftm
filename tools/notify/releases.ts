// Dependabot が対応していないツールとパッケージの、新しいバージョンを調べる。
import type { Api } from "../check-vulnerabilities/api.ts";
import { compare } from "../check-vulnerabilities/judge.ts";
import type { Label, Target } from "../check-vulnerabilities/versions.ts";

type Release = { version: string; date: string };
type Fields = Record<string, unknown>;

const DAY = 86_400_000;
// 公開されたばかりのバージョンは使わない
const MIN_DAYS = 7;

function fields(value: unknown): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("応答の形が違う");
  return value as Fields;
}

function list(value: unknown): Fields[] {
  if (!Array.isArray(value)) throw new Error("応答の形が違う");
  return value.map(fields);
}

const github = (repository: string, prefix: string) => async (_: string, api: Api) =>
  list(await api.get(`https://api.github.com/repos/${repository}/releases?per_page=100`))
    .filter(({ draft, prerelease, tag_name: tag }) => !draft && !prerelease && String(tag).startsWith(prefix))
    .map(({ tag_name: tag, published_at: date }) => ({
      version: String(tag).slice(prefix.length),
      date: String(date),
    }));

const SOURCES: Partial<Record<Label, (name: string, api: Api) => Promise<Release[]>>> = {
  Node: async (_, api) =>
    list(await api.get("https://nodejs.org/dist/index.json")).map(({ version, date }) => ({
      version: String(version).slice(1),
      date: String(date),
    })),
  pnpm: async (name, api) => {
    const { versions, time } = fields(await api.get(`https://registry.npmjs.org/${name}`));
    const dates = fields(time);
    return Object.entries(fields(versions))
      .filter(([, details]) => fields(details)["deprecated"] === undefined)
      .map(([version]) => ({ version, date: String(dates[version]) }));
  },
  Erlang: github("erlang/otp", "OTP-"),
  Gleam: github("gleam-lang/gleam", "v"),
  mise: github("jdx/mise", "v"),
  Hex: async (name, api) => {
    const { releases, retirements } = fields(await api.get(`https://hex.pm/api/packages/${name}`));
    const retired = Object.keys(fields(retirements ?? {}));
    return list(releases)
      .map(({ version, inserted_at: date }) => ({ version: String(version), date: String(date) }))
      .filter(({ version }) => !retired.includes(version));
  },
};

const parts = (version: string) => version.split(".").map(Number);

// 同じメジャーバージョンの最新と、全体の最新のうち、いまより新しいもの
export function findNewer(current: string, releases: Release[], today: Date): string[] {
  const stable = releases.filter(({ version }) => /^\d+(?:\.\d+)+$/.test(version));
  // いまのバージョンも見つからなければ、調べ方が合っていない
  if (!stable.some(({ version }) => version === current)) throw new Error("いまのバージョンが一覧にない");
  const newer = stable
    .filter(({ date }) => today.getTime() - Date.parse(date) >= MIN_DAYS * DAY)
    .map(({ version }) => version)
    .filter((version) => compare(parts(version), parts(current)) > 0)
    .sort((a, b) => compare(parts(a), parts(b)));
  const same = newer.findLast((version) => parts(version)[0] === parts(current)[0]);
  return [...new Set([same, newer.at(-1)])].filter((version) => version !== undefined);
}

export async function checkReleases(targets: Target[], api: Api, today: Date): Promise<string[]> {
  const lines = targets.map(async ({ label, name, version }) => {
    const source = SOURCES[label];
    if (!source) return [];
    try {
      const newer = findNewer(version, await source(name, api), today);
      return newer.length > 0 ? [`${name} ${version} → ${newer.join("、")}`] : [];
    } catch (error) {
      return [`⚠️ ${name} を調べられなかった（${error instanceof Error ? error.message : "不明"}）`];
    }
  });
  return (await Promise.all(lines)).flat();
}
