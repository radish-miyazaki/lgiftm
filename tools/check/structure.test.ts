import assert from "node:assert/strict";
import { test } from "node:test";
import { checkStructure } from "./structure.ts";

const check = (path: string, source = "") => checkStructure([path], () => source);

test("TypeScript を、入口と決めたフォルダだけに置く", () => {
  for (const path of [
    "client/src/client/main.ts",
    "client/src/client/image_worker.ts",
    "client/src/client/gif/a.ts",
    "client/src/client/platform/a.ts",
    "server/src/server/api_worker.ts",
    "server/src/server/image_worker.ts",
    "server/src/server/platform/a.ts",
    "server/src/server/account/login.gleam",
    "server/test/server/account/a.ts",
    "tools/check/a.ts",
  ]) {
    assert.deepEqual(check(path), [], path);
  }
  for (const path of [
    "client/src/client/a.ts",
    "client/src/client/editor/gif/a.ts",
    "client/src/client/gif_a.ts",
    "client/src/main.ts",
    "server/src/server/a.ts",
    "server/src/server/account/a.ts",
    "server/src/server/account/api_worker.ts",
    "server/src/server/gif/a.ts",
    "core/src/core/a.ts",
  ]) {
    assert.equal(check(path).length, 1, path);
  }
});

test("入口のほかの TypeScript から、Gleam の関数を呼ばせない", () => {
  const path = "server/src/server/platform/a.ts";
  const allowed = `import type { Row, run } from "./a.mjs";
import { type List, List$Empty, List$NonEmpty as cons } from "../../gleam.mjs";
import {
  type Reply$,
  Reply$Failed, // 失敗したとき
  Reply$isRows,
} from "./a.mjs";
import { sign } from "./secret.ts";
// import { run } from "./a.mjs";
`;
  assert.deepEqual(check(path, allowed), []);
  const cases = [
    'import { run } from "./a.mjs";',
    'import { Reply$Rows, run as Reply$run } from "./a.mjs";',
    'import {\n  type Reply$,\n  max_size,\n} from "./a.mjs";',
    // JavaScript の予約語と同じ名前の関数
    'import { delete$ } from "./a.mjs";',
    'import * as a from "./a.mjs";',
    'import a from "./a.mjs";',
    'export { run } from "./a.mjs";',
    'export * from "./a.mjs";',
    'const a = await import("./a.mjs");',
    'import { Result$Ok } from "../../gleam.mjs";',
    'import {\n  Reply$Rows, // 行 (仮)\n  run,\n} from "./a.mjs";',
    'const a = "image/*";\nimport { run } from "./a.mjs";\n/** 説明 */',
  ];
  for (const source of cases) {
    assert.equal(check(path, source).length, 1, source);
    assert.deepEqual(check("server/src/server/api_worker.ts", source), [], source);
  }
});

test("フォルダの間の import の向きを守らせる", () => {
  const gleam = (from: string, to: string) =>
    check(`${from}.gleam`, `import gleam/list\nimport core/limit\nimport ${to}`);
  const [client, server] = ["client/src/client", "server/src/server"];
  for (const [from, to] of [
    [`${client}/platform/player`, "client/platform/clock"],
    [`${client}/page`, "client/platform/player"],
    [`${client}/editor/history`, "client/source"],
    [`${server}/platform/d1`, "server/platform/promise"],
    [`${server}/account/login`, "server/account/session"],
    [`${server}/account/login`, "server/platform/d1.{type Database}"],
    [`${server}/image/publish`, "server/delivery"],
    [`${server}/delivery`, "server/platform/r2"],
    [`${server}/api`, "server/account/login"],
    [`${server}/api`, "server/image/publish"],
  ]) {
    assert.deepEqual(gleam(from!, to!), [], `${from} → ${to}`);
  }
  for (const [from, to] of [
    [`${client}/platform/player`, "client/source.{type OpenError}"],
    [`${server}/platform/d1`, "server/account/login"],
    [`${server}/platform/d1`, "server/delivery"],
    [`${server}/platform/d1`, "server/image/record"],
    [`${server}/platform/d1`, "server/api"],
    [`${server}/account/login`, "server/image/publish"],
    [`${server}/account/login`, "server/api"],
    [`${server}/account/login`, "server/delivery"],
    [`${server}/image/publish`, "server/account/session"],
    [`${server}/image/publish`, "server/api"],
    [`${server}/delivery`, "server/image/record"],
    [`${server}/delivery`, "server/account/session"],
  ]) {
    assert.equal(gleam(from!, to!).length, 1, `${from} → ${to}`);
  }

  const typescript = (path: string, target: string) => check(path, `import type { A } from "${target}";\n`);
  const platform = `${client}/platform/player.ts`;
  for (const target of [
    "./player.mjs",
    "./caption.ts",
    "../gif/frames.ts",
    "../../gleam.mjs",
    "../../../../hosts.ts",
  ]) {
    assert.deepEqual(typescript(platform, target), [], target);
  }
  for (const target of ["../source.mjs", "../image_worker.ts", "../editor/history.mjs"]) {
    assert.equal(typescript(platform, target).length, 1, target);
  }
  for (const target of ["../platform/player.ts", "../image_file.ts"]) {
    assert.equal(typescript(`${client}/gif/gif_reader.ts`, target).length, 1, target);
  }
  for (const source of ['// import "../page.ts";', 'const a = 1 / 2; // import "../page.ts";']) {
    assert.deepEqual(check(`${client}/gif/a.ts`, source), [], source);
  }
  for (const line of ["", '"image/*";', "const a = 1 / 2; // src/**/*.ts"]) {
    const source = `${line}\nimport "../page.ts";\n/** 説明 */`;
    assert.equal(check(`${client}/gif/a.ts`, source).length, 1, source);
  }
  for (const comment of ["// import server/image/publish", "/// import server/image/publish"]) {
    assert.deepEqual(check(`${server}/account/login.gleam`, comment), [], comment);
  }
  const strings = 'const a = "image/*"\nimport server/image/publish\nconst b = "*/"';
  assert.equal(check(`${server}/account/login.gleam`, strings).length, 1);
  assert.equal(check(`${client}/gif/a.ts`, 'await import("../page.ts");').length, 1);
  assert.equal(check(`${client}/gif/a.ts`, 'export { a } from "../page.ts";').length, 1);
});

test("計算だけを行うコードから、画面や外部の処理を使わせない", () => {
  const path = "client/src/client/motion/pose.gleam";
  for (const source of [
    "import gleam/float\nimport gleam/list.{map}\nimport gleam/option.{type Option, None, Some}",
    "import core/phrase.{type Phrase}",
    "import client/motion/easing as ease",
    "// import lustre\n/// @external は使わない",
  ]) {
    assert.deepEqual(check(path, source), [], source);
  }
  for (const source of [
    "import lustre",
    "import lustre/effect.{type Effect}",
    "import gleam/io",
    "import gleam/json",
    "import gleam/javascript/promise",
    "import gleeunit",
    "import core_extra/clock",
    "import server/api",
    "import client/page",
    "import client/platform/timer",
    "import client/editor/history",
    "import client/motion_timer",
    "import client/gif/gif_reader",
    "import client/source",
    '@external(javascript, "./now.ts", "now")\npub fn now() -> Int',
    'pub fn one() { 1 }\n\n  @external(erlang, "a", "b")\nfn now() -> Int',
  ]) {
    assert.equal(check(path, source).length, 1, source);
    assert.equal(check("client/src/client/motion.gleam", source).length, 1, source);
    assert.equal(check("client/src/client/motion/easing/curve.gleam", source).length, 1, source);
  }
  for (const core of ["core/src/core/limit.gleam", "core/src/core/limit/gif.gleam"]) {
    assert.deepEqual(check(core, "import core/phrase\nimport gleam/int\nimport gleam/string"), [], core);
    for (const target of ["gleam/io", "gleam/json", "lustre/effect"]) {
      assert.equal(check(core, `import ${target}`).length, 1, `${core} → ${target}`);
    }
  }
  assert.equal(check("client/src/client/motion/a.ts").length, 1);
  // ほかのフォルダでは、どれも使ってよい
  const source =
    'import lustre/effect\nimport gleam/io\n\n@external(javascript, "./now.ts", "now")\npub fn now() -> Int';
  for (const other of ["page", "platform/clock", "editor/motion", "motion_timer"]) {
    assert.deepEqual(check(`client/src/client/${other}.gleam`, source), [], other);
  }
});
