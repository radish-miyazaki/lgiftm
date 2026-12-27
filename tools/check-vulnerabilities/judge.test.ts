import assert from "node:assert/strict";
import { test } from "node:test";
import { isAffected, isSerious, merge, readExclusions, toSeverity } from "./judge.ts";

test("重大度の書き方の違いをそろえ、知らない書き方は不明にする", () => {
  assert.deepEqual(["HIGH", "Critical", "MODERATE", "Medium", "low"].map(toSeverity), [
    "high",
    "critical",
    "medium",
    "medium",
    "low",
  ]);
  for (const value of [undefined, null, "", "none", "CVSS:4.0/AV:N"]) assert.equal(toSeverity(value), undefined);
});

test("重大度が不明なら High 以上として扱う", () => {
  const judged = [undefined, "low", "medium", "high", "critical"] as const;
  assert.deepEqual(
    judged.map((severity) => isSerious({ ids: [], severity })),
    [true, false, false, true, true],
  );
});

test("別の ID で登録された同じ脆弱性をまとめ、重大度は高いほうを使う", () => {
  const merged = merge([
    { ids: ["GHSA-1", "CVE-1"], severity: "medium" },
    { ids: ["EEF-CVE-2"], severity: undefined },
    // 前の 2 つは、この記録で初めて同じだとわかる
    { ids: ["CVE-1", "EEF-CVE-2"], severity: "high" },
    { ids: ["CVE-3"], severity: "low" },
  ]);
  assert.deepEqual(merged, [
    { ids: ["GHSA-1", "CVE-1", "EEF-CVE-2"], severity: "high" },
    { ids: ["CVE-3"], severity: "low" },
  ]);
});

test("修正済みのバージョンと比べる", () => {
  const cases: [string, string[], boolean | undefined][] = [
    ["29.1.2", ["27.3.4.21, 28.5.0.10, 29.2"], true],
    ["29.2", ["27.3.4.21, 28.5.0.10, 29.2"], false],
    ["29.2", ["29.2.0"], false],
    ["29.2.0.1", ["29.2"], false],
    // 同じメジャーバージョンに修正済みが 2 つあれば、新しいほうと比べる
    ["29.1.1", ["29.0.9, 29.1.3"], true],
    // 同じメジャーバージョンに修正済みがない
    ["27.0", ["26.1", "28.1"], true],
    ["30.0", ["28.1, 29.2"], false],
    ["2026.10.9", ["v2026.10.10"], true],
    ["1.19.2", [">= 1.19.2"], false],
    // 修正済みのバージョンがまだない
    ["1.0.0", [""], true],
    ["1.0.0", [">=0.9.0 <1.0.0"], undefined],
    ["1.0.0", ["1.0.0-rc1"], undefined],
  ];
  for (const [version, patched, expected] of cases) {
    assert.equal(isAffected(version, patched), expected, `${version} と ${patched.join("、")}`);
  }
});

test("除外の期限は当日まで有効で、30 日より先は許可しない", () => {
  const read = (expires: string, id = "CVE-2026-0001") =>
    readExclusions([{ id, expires }], new Date("2026-12-27T23:00:00Z"));
  assert.deepEqual(read("2026-12-27"), { ids: ["CVE-2026-0001"], problems: [] });
  assert.deepEqual(read("2027-01-26").problems, []);
  assert.deepEqual(read("2026-12-26"), { ids: [], problems: [] });
  assert.equal(read("2027-01-27").problems.length, 1);
  for (const expires of ["", "2027-1-1", "2026-13-01"]) assert.equal(read(expires).problems.length, 1, expires);
  assert.equal(read("2027-01-01", "lodash").problems.length, 1);
});
