// 外部の API には接続しない。応答は、本物と同じ形で作る。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { checkVulnerabilities, EXCLUSIONS_PATH, isMixed } from "./check.ts";
import type { Exclusion } from "./judge.ts";
import { KNOWN } from "./sources.ts";
import type { Target } from "./versions.ts";

const SHA = "0".repeat(40);
const TARGETS: Target[] = [
  { label: "npm", name: "a", version: "1.0.0" },
  { label: "Hex", name: "gleam_stdlib", version: "1.0.0" },
  { label: "Node", name: "node", version: "99.0.0" },
  { label: "pnpm", name: "pnpm", version: "99.0.0" },
  { label: "Erlang", name: "erlang", version: "99.0" },
  { label: "Gleam", name: "gleam", version: "99.0.0" },
  { label: "mise", name: "mise", version: "9999.1.1" },
  { label: "GitHub Actions", name: "actions/checkout", version: "99.0.0", commit: SHA },
];
const HIGH = { id: "GHSA-old", database_specific: { severity: "HIGH" } };
const advisory = (name: string, patched: string | null, severity = "high") => ({
  ghsa_id: `GHSA-${name}`,
  cve_id: null,
  severity,
  vulnerabilities: [{ package: { name }, patched_versions: patched }],
});

type Request = {
  url: string;
  name: string | undefined;
  version: string | undefined;
  page: string | undefined;
  token: string | null;
};
type Answer = (request: Request) => unknown;

function normal({ url, name, version }: Request): unknown {
  if (url.includes("api.osv.dev"))
    return KNOWN.some((known) => known.name === name && known.version === version) ? { vulns: [HIGH] } : {};
  if (url.includes("/repos/erlang/")) return [advisory("OTP", "29.2")];
  if (url.includes("/repos/gleam-lang/")) return [advisory("gleam.run/gleam", "1.18.0")];
  if (url.includes("/repos/jdx/")) return [advisory("mise", "2026.12.17")];
  if (url.includes("/commits/")) return { sha: SHA };
  return url.includes("tj-actions") ? [{ ghsa_id: "GHSA-old", cve_id: "CVE-1-1", severity: "high" }] : [];
}

// answer が undefined を返したら、脆弱性がないときの応答にする
async function check(answer: Answer = () => undefined, exclusions: Exclusion[] = [], targets = TARGETS) {
  const requests: Request[] = [];
  const results = await checkVulnerabilities({ targets, unread: [] }, exclusions, new Date("2026-12-27"), {
    token: "secret",
    wait: async () => {},
    fetch: async (input, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const token = new Headers(init?.headers).get("authorization");
      const { package: { name } = { name: undefined }, version, page_token: page } = body;
      const request = { url: String(input), name, version, page, token };
      requests.push(request);
      const value = answer(request) ?? normal(request);
      return value instanceof Response ? value : Response.json(value);
    },
  });
  const failed = results.filter(({ status }) => status !== "成功");
  return {
    results,
    requests,
    failed: failed.map(({ name, status }) => `${name} ${status}`),
    details: results.flatMap((r) => r.details),
  };
}
const forA =
  (value: unknown): Answer =>
  ({ name }) =>
    name === "a" ? value : undefined;

test("脆弱性がなければ、全部の対象が成功する", async () => {
  const { results, failed } = await check();
  assert.deepEqual(failed, []);
  assert.equal(results.length, 10);
});

test("GitHub の token は、GitHub の API だけに渡す", async () => {
  const { requests } = await check(forA({ vulns: [{ id: "CVE-2026-1" }] }));
  assert.ok(requests.some(({ url }) => url.startsWith("https://cveawg.mitre.org/")));
  for (const { url, token } of requests) assert.equal(token !== null, url.startsWith("https://api.github.com/"), url);
});

test("High 以上は失敗し、High 未満は失敗しない", async () => {
  const found = (severity: string) => forA({ vulns: [{ id: "GHSA-a", database_specific: { severity } }] });
  assert.deepEqual((await check(found("HIGH"))).failed, ["npm（1 件） 対応が必要"]);
  const moderate = await check(found("MODERATE"));
  assert.deepEqual(moderate.failed, []);
  assert.match(moderate.details.join(), /GHSA-a/);
  // 取り下げられた記録
  assert.deepEqual((await check(forA({ vulns: [{ ...HIGH, withdrawn: "2026-01-01" }] }))).failed, []);
});

test("重大度がなければ CVE の記録を使い、それもなければ失敗する", async () => {
  const record = {
    id: "EEF-CVE-2026-1",
    aliases: ["CVE-2026-1"],
    severity: [{ type: "CVSS_V4", score: "CVSS:4.0/AV:N" }],
  };
  const withCve =
    (cve: unknown): Answer =>
    ({ url, name }) =>
      name === "a" ? { vulns: [record] } : url.includes("cveawg") ? cve : undefined;
  const cve = (baseSeverity: string) => ({
    containers: { cna: { metrics: [{ cvssV4_0: { baseSeverity }, format: "CVSS" }] } },
  });
  assert.deepEqual((await check(withCve(cve("MEDIUM")))).failed, []);
  for (const answer of [cve("HIGH"), { containers: { cna: {} } }, new Response(null, { status: 404 })]) {
    assert.deepEqual((await check(withCve(answer))).failed, ["npm（1 件） 対応が必要"]);
  }
});

test("OSV の応答を最後のページまで読む", async () => {
  const { failed, requests } = await check(({ name, page }) =>
    name !== "a" ? undefined : page === "2" ? { vulns: [HIGH] } : { next_page_token: "2" },
  );
  assert.deepEqual(failed, ["npm（1 件） 対応が必要"]);
  assert.equal(requests.filter(({ name }) => name === "a").length, 2);
});

test("GitHub の一覧を最後のページまで読む", async () => {
  const link = (url: string) => ({ headers: { link: `<${url}>; rel="next"` } });
  const next = "https://api.github.com/repositories/1/security-advisories?page=2";
  const { failed } = await check(({ url }) => {
    if (url === next) return [advisory("OTP", "100.0")];
    return url.includes("/repos/erlang/") ? Response.json([advisory("OTP", "29.2")], link(next)) : undefined;
  });
  assert.deepEqual(failed, ["Erlang（1 件） 対応が必要"]);
  const other = await check(({ url }) =>
    url.includes("/repos/erlang/") ? Response.json([], link("https://example.com/")) : undefined,
  );
  assert.deepEqual(other.failed, ["Erlang（1 件） 調べられなかった"]);
});

test("応答の形が違えば、調べられなかったことにする", async () => {
  for (const value of [
    [],
    { error: "x" },
    { vulns: {} },
    { vulns: [{}] },
    { vulns: ["GHSA-a"] },
    new Response("<html>"),
  ]) {
    assert.deepEqual((await check(forA(value))).failed, ["npm（1 件） 調べられなかった"], JSON.stringify(value));
  }
});

test("サーバーのエラーは 3 回まで試し、ほかのエラーは 1 回でやめる", async () => {
  for (const [status, count] of [
    [500, 3],
    [403, 1],
  ] as const) {
    const { failed, requests } = await check(({ name }) => (name === "a" ? new Response(null, { status }) : undefined));
    assert.deepEqual(failed, ["npm（1 件） 調べられなかった"]);
    assert.equal(requests.filter(({ name }) => name === "a").length, count);
  }
  let count = 0;
  const { failed } = await check(({ name }) =>
    name === "a" && ++count < 3 ? new Response(null, { status: 503 }) : undefined,
  );
  assert.deepEqual(failed, []);
});

test("古いバージョンの脆弱性が見つからなければ、調べられなかったことにする", async () => {
  const { failed } = await check(({ url, name }) => {
    if (name === "phoenix") return {};
    return url.includes("tj-actions") ? [] : undefined;
  });
  assert.deepEqual(failed, ["Hex（1 件） 調べられなかった", "GitHub Actions（1 件） 調べられなかった"]);
});

test("対象が見つからないか、読み取れない行があれば失敗する", async () => {
  const { failed } = await check(undefined, [], TARGETS.slice(1));
  assert.deepEqual(failed, ["npm（0 件） 調べられなかった"]);
  const options = { fetch: async () => Response.json({}), token: undefined, wait: async () => {} };
  const [reading] = await checkVulnerabilities({ targets: [], unread: ["mise.toml: x"] }, [], new Date(), options);
  assert.equal(reading?.status, "調べられなかった");
});

test("修正済みのバージョンを読み取れない情報は、High 以上として扱う", async () => {
  for (const entry of [advisory("OTP", "soon", "low"), advisory("other", "1.0", "low"), advisory("OTP", null)]) {
    const { failed } = await check(({ url }) =>
      url.includes("/repos/erlang/") ? [advisory("OTP", "29.2"), entry] : undefined,
    );
    assert.deepEqual(failed, ["Erlang（1 件） 対応が必要"]);
  }
});

test("Actions のタグと SHA が違うか、タグがなければ失敗する", async () => {
  for (const answer of [{ sha: "1".repeat(40) }, new Response(null, { status: 404 })]) {
    const { failed } = await check(({ url }) => (url.includes("/commits/") ? answer : undefined));
    assert.deepEqual(failed, ["GitHub Actions（1 件） 調べられなかった"]);
  }
});

test("期限内の除外だけを使う", async () => {
  const found = forA({ vulns: [{ ...HIGH, id: "GHSA-a", aliases: ["CVE-2026-1"] }] });
  assert.deepEqual((await check(found, [{ id: "CVE-2026-1", expires: "2026-12-27" }])).failed, []);
  assert.deepEqual((await check(found, [{ id: "CVE-2026-1", expires: "2026-12-26" }])).failed, [
    "npm（1 件） 対応が必要",
  ]);
  assert.deepEqual((await check(found, [{ id: "CVE-2026-2", expires: "2026-12-27" }])).failed, [
    "npm（1 件） 対応が必要",
  ]);
  assert.deepEqual((await check(undefined, [{ id: "CVE-2026-1", expires: "2027-02-01" }])).failed, [
    "除外（1 件） 対応が必要",
  ]);
  // 直した後に残った除外では失敗しない
  const unused = await check(undefined, [{ id: "CVE-2026-1", expires: "2026-12-27" }]);
  assert.deepEqual(unused.failed, []);
  assert.match(unused.details.join(), /使われていない除外/);
});

test("除外の変更は単独の PR にする", () => {
  assert.equal(isMixed([EXCLUSIONS_PATH]), false);
  assert.equal(isMixed(["package.json"]), false);
  assert.equal(isMixed([EXCLUSIONS_PATH, "package.json"]), true);
});

test("CI では --details を使えない", () => {
  for (const name of ["CI", "GITHUB_ACTIONS"]) {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "main.ts"), "--details"],
      {
        env: { [name]: "true" },
        encoding: "utf8",
      },
    );
    assert.equal(status, 1);
    assert.equal(stdout, "");
    assert.match(stderr, /CI では使えない/);
  }
});
