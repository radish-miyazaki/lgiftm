// ビルドした Worker に要求を渡して、応答を確かめる。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { Parts } from "../../build/dev/javascript/server/server/measure_trials.ts";

// Node には cloudflare:workers がない
const ENTRYPOINT = "export class WorkerEntrypoint { constructor(ctx, env) { this.env = env; } }";
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "cloudflare:workers"
      ? { url: `data:text/javascript,${encodeURIComponent(ENTRYPOINT)}`, shortCircuit: true }
      : next(specifier, context),
});
const { default: worker, MeasureParts } = await import("../../build/dev/javascript/server/server/worker.ts");

const env = { VERSION: { id: "version-id", tag: "commit-sha", timestamp: "2026-12-27T00:00:00Z" } };
// 自分を呼ぼうとしたら失敗にする
const fail = async () => assert.fail("自分を呼んだ");
const parts = { checkPart: fail, copy: fail, spin: fail };
const request = (path: string, method = "GET", headers = {}, bindings = {}) =>
  worker.fetch(
    new Request(`https://example.com${path}`, { method, headers }),
    { ...env, ...bindings },
    { exports: { MeasureParts: parts } },
  );

test("動いているバージョンの ID と commit を返す", async () => {
  const response = await request("/api/version?a=1");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: "version-id", commit: "commit-sha" });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("ほかの path と method には、本文のない 404 を返す", async () => {
  for (const response of [
    await request("/"),
    await request("/api/version", "POST"),
    await request("/api/measure/i/measure0000000000000000001.gif"),
  ]) {
    assert.equal(response.status, 404);
    assert.equal(await response.text(), "");
  }
});

const TRY = "/api/measure/try";
const SLOT = "/i/measure0000000000000000001.gif";

test("外からの要求と、合言葉の違う要求は、自分を呼ぶ入口に届かない", async () => {
  const bucket = new Proxy({}, { get: (_, name) => assert.fail(`bucket の ${String(name)} が呼ばれた`) });
  const paths = ["/MeasureParts", "/MeasureParts/spin", "/api/MeasureParts", "/api/measure/MeasureParts"];
  for (const name of ["store-512k", "check-256k", "copy", "spin-apart", "spin-together"])
    paths.push(`${TRY}/${name}${SLOT}`);
  for (const path of paths) {
    for (const headers of [{}, { "x-measure-key": createHash("sha256").update("wrong").digest("hex") }]) {
      assert.equal((await request(path, "POST", headers, { IMAGES: bucket })).status, 404, path);
    }
  }
});

test("自分を呼ぶ入口は、HTTP の要求を受け取る処理を持たない", () => {
  const names = Object.getOwnPropertyNames(MeasureParts.prototype);
  assert.deepEqual(names.sort(), ["checkPart", "constructor", "copy", "spin"]);
});

test("自分を呼ぶ入口は、env の bucket を使い、なければ失敗する", async () => {
  const calls: string[] = [];
  const bucket = {
    async get(key: string, options: unknown) {
      calls.push(`get ${key} ${JSON.stringify(options)}`);
      return { etag: "e", body: new Blob(["text"]).stream() };
    },
    async put(key: string) {
      calls.push(`put ${key}`);
    },
  };
  const create = (bindings: object): Parts => Reflect.construct(MeasureParts, [{}, bindings]);
  const progress = { offset: 0, frames: 0, isInImage: false };
  const input = { key: "a", image: { etag: "e", size: 4 }, progress, length: 9 };
  assert.equal(await create({ IMAGES: bucket }).copy("from", "to", "e"), true);
  assert.equal(await create({ IMAGES: bucket }).checkPart(input), undefined);
  assert.deepEqual(calls, [
    'get from {"onlyIf":{"etagMatches":"e"}}',
    "put to",
    'get a {"onlyIf":{"etagMatches":"e"},"range":{"offset":0,"length":4}}',
  ]);
  await assert.rejects(create({}).copy("from", "to", "e"), /bucket がない/);
  await assert.rejects(create({}).checkPart(input), /bucket がない/);
});
