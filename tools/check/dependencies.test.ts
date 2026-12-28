import assert from "node:assert/strict";
import { test } from "node:test";
import { checkGleamPackages, checkImports, checkNpmPackages } from "./dependencies.ts";

const entry = (name: string, requirements: string[] = [], source = 'source = "hex", outer_checksum = "00"') =>
  `  { name = "${name}", version = "1.0.0", build_tools = ["gleam"], requirements = [${requirements.map((r) => `"${r}"`).join(", ")}], ${source} },`;
const manifest = (...entries: string[]) => `packages = [\n${entries.join("\n")}\n]\n\n[requirements]\n`;

test("許可した依存と、リポジトリの中のパッケージを許可する", () => {
  const text = manifest(
    entry("core", ["gleam_stdlib"], 'source = "local", path = "../core"'),
    entry("gleam_stdlib", [], 'otp_app = "gleam_stdlib", source = "hex", outer_checksum = "00"'),
    entry("lustre", ["gleam_json", "houdini"]),
    entry("gleam_json", ["gleam_stdlib"]),
    entry("houdini"),
  );
  assert.deepEqual(checkGleamPackages("client", ["core", "gleam_stdlib", "lustre"], text), []);
});

test("開発用の依存は対象にしない", () => {
  const text = manifest(entry("gleam_stdlib"), entry("gleeunit", ["gleam_stdlib"]));
  assert.deepEqual(checkGleamPackages("core", ["gleam_stdlib"], text), []);
});

test("許可していない直接の依存と間接の依存を拒否する", () => {
  const direct = checkGleamPackages("core", ["other"], manifest(entry("other")));
  assert.equal(direct.length, 1);
  assert.match(direct[0]!, /other/);
  const text = manifest(entry("lustre", ["gleam_json"]), entry("gleam_json", ["hidden"]), entry("hidden"));
  const indirect = checkGleamPackages("client", ["lustre"], text);
  assert.equal(indirect.length, 1);
  assert.match(indirect[0]!, /hidden/);
});

test("許可した名前でも、取得元が違えば拒否する", () => {
  const git = entry("lustre", [], 'source = "git", repo = "https://example.com/lustre.git", commit = "00"');
  const local = entry("lustre", [], 'source = "local", path = "../lustre"');
  for (const text of [git, local, entry("lustre")].map((e) => manifest(e))) {
    assert.equal(checkGleamPackages("client", ["lustre"], text).length, text.includes('"hex"') ? 0 : 1, text);
  }
  assert.equal(checkGleamPackages("client", ["core"], manifest(entry("core"))).length, 1);
  const elsewhere = entry("core", [], 'source = "local", path = "../../core"');
  assert.equal(checkGleamPackages("client", ["core"], manifest(elsewhere)).length, 1);
});

test("manifest.toml を読み取れないときは失敗する", () => {
  assert.notEqual(checkGleamPackages("core", [], "").length, 0);
  assert.notEqual(checkGleamPackages("core", [], manifest('  { name = "a" },')).length, 0);
  assert.notEqual(checkGleamPackages("core", ["gleam_stdlib"], manifest()).length, 0);
});

test("npm は devDependencies だけを許可する", () => {
  assert.deepEqual(checkNpmPackages("package.json", '{ "devDependencies": { "typescript": "7.1.2" } }'), []);
  for (const key of ["dependencies", "optionalDependencies", "peerDependencies", "bundleDependencies"]) {
    assert.equal(checkNpmPackages("package.json", `{ "${key}": { "a": "1.0.0" } }`).length, 1, key);
  }
});

test("npm のパッケージの実行時の import を拒否する", () => {
  const cases = [
    'import { a } from "a";',
    'import a from "@scope/a";',
    'import "a";',
    'export { a } from "a";',
    'const a = await import("a");',
    "const a = await import(name);",
    'import { type A } from "a";',
    'import a/* b */from "a";',
  ];
  for (const source of cases) assert.equal(checkImports("a.ts", source).length, 1, source);
  for (const line of ['const a = "image/*";', "const a = 1; // image/*", "const a = 1 / 2; // src/**/*.ts"]) {
    const source = `${line}\nimport "a";\n/** 説明 */\n`;
    assert.equal(checkImports("a.ts", source).length, 1, source);
  }
});

test("相対パス、組み込みのモジュール、型だけの import を許可する", () => {
  const source = `import { a } from "./a.ts";
import { b } from "../b.ts";
import { env } from "cloudflare:workers";
import { Buffer } from "node:buffer";
import type { C } from "c";
// import "d";
const half = 1 / 2; // import "e";
export const from = (value: C) => a(b, env, Buffer, value);
export const list = Array.from("abc").concat(Array.from(from));
`;
  assert.deepEqual(checkImports("a.ts", source), []);
});
