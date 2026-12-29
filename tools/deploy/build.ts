// cf build の結果が、デプロイしようとしている環境のもので、binding に必須の項目があるか、
// 静的アセットを使うなら画面が入っているかを確かめる。
import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PRODUCTION, STAGING } from "../../hosts.ts";
import { parse } from "./cf.ts";

type Environment = { image: string; mode: "staging" | "production"; hosts: typeof STAGING };
// API の Worker の名前と、同じ環境の画像の Worker の名前、cf build --mode に渡す値、ホスト名
const ENVIRONMENTS = new Map<string, Environment>([
  ["lgiftm-api-staging", { image: "lgiftm-img-staging", mode: "staging", hosts: STAGING }],
  ["lgiftm-api", { image: "lgiftm-img", mode: "production", hosts: PRODUCTION }],
]);

export type Worker = {
  name: string;
  kind: "image" | "api";
  mode: Environment["mode"];
  host: string;
  // 使う D1 の ID
  database: string | undefined;
  // 公開中の画像を置く bucket の名前
  images: string;
};

// 使ってよい binding の種類と、必須の項目
const IMAGE_BINDINGS = new Map<unknown, string | undefined>([
  ["version-metadata", undefined],
  ["r2", "name"],
]);
const API_BINDINGS = new Map<unknown, string | undefined>([
  ...IMAGE_BINDINGS,
  ["d1", "id"],
  // secret の値は Cloudflare だけに置くので、ビルドの結果には名前だけがある
  ["secret", undefined],
  ["text", "value"],
  // 中身は checkRateLimit で確かめる
  ["rate-limit", undefined],
]);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

async function readObject(path: string): Promise<Record<string, unknown>> {
  const value = parse(await readFile(path, "utf8").catch(() => ""));
  if (!isObject(value)) throw new Error("ビルドの結果を読み取れない");
  return value;
}

// cf build はどちらも通すので、ここで断る
function checkRateLimit(name: string, { namespace, scope }: Record<string, unknown>): void {
  // 数えるのは Cloudflare の場所ごとと決めたので、scope は使わない
  if (scope !== undefined) throw new Error(`回数の制限に scope は使わない: ${name}`);
  if (typeof namespace !== "string" || !/^[1-9]\d*$/.test(namespace)) {
    throw new Error(`回数の制限の namespace が、1 以上の整数ではない: ${name}`);
  }
}

function readBindings(env: unknown, kind: Worker["kind"]): Pick<Worker, "database" | "images"> {
  if (!isObject(env)) throw new Error("binding を読み取れない");
  const allowed = kind === "image" ? IMAGE_BINDINGS : API_BINDINGS;
  const types: unknown[] = [];
  const databases: string[] = [];
  for (const [name, binding] of Object.entries(env)) {
    const type = isObject(binding) ? binding["type"] : undefined;
    if (!isObject(binding) || !allowed.has(type)) throw new Error(`使ってよい種類の binding ではない: ${name}`);
    const required = allowed.get(type);
    if (required && !binding[required]) throw new Error(`binding に ${required} がない: ${name}`);
    if (type === "rate-limit") checkRateLimit(name, binding);
    types.push(type);
    if (type === "d1") databases.push(String(binding["id"]));
  }
  // migration のフォルダは 1 つだけ
  if (databases.length > 1) throw new Error("D1 の binding が 2 つ以上ある");
  for (const required of kind === "image" ? IMAGE_BINDINGS.keys() : []) {
    if (types.filter((type) => type === required).length !== 1) {
      throw new Error(`画像の Worker の ${required} の binding が 1 つではない`);
    }
  }
  const images = env["IMAGES"];
  if (!isObject(images) || images["type"] !== "r2") throw new Error("r2 の binding の IMAGES がない");
  return { database: databases[0], images: String(images["name"]) };
}

async function readWorker(directory: string, { image, mode, hosts }: Environment): Promise<Worker> {
  const { name, env, assets } = await readObject(join(directory, "worker.config.json"));
  const kind = name === image ? "image" : "api";
  const bindings = readBindings(env, kind);
  // 入口の index.html がないと、cf build は画面のビルドを省いて成功する
  for (const file of assets === undefined ? [] : ["index.html", "_headers"]) {
    await access(join(directory, "assets", file)).catch(() => {
      throw new Error(`静的アセットに ${file} がない`);
    });
  }
  return { name: String(name), kind, mode, host: kind === "image" ? hosts.image : hosts.screen, ...bindings };
}

// ビルドした Worker を、デプロイする順に返す。API が返す画像の URL を先に使えるように、画像の Worker を先にする
export async function checkBuild(output: string, api: string): Promise<Worker[]> {
  const environment = ENVIRONMENTS.get(api);
  if (!environment) throw new Error(`デプロイできる Worker ではない: ${api}`);

  const { buildContext } = await readObject(join(output, "config.json"));
  const mode = isObject(buildContext) ? buildContext["mode"] : undefined;
  if (mode !== environment.mode) throw new Error(`--mode ${environment.mode} でビルドしていない`);

  const folders = await readdir(join(output, "workers")).catch(() => []);
  const workers = await Promise.all(folders.map((folder) => readWorker(join(output, "workers", folder), environment)));
  const names = workers.map(({ name }) => name).sort();
  if (names.join() !== [api, environment.image].sort().join()) {
    throw new Error(`ビルドした Worker が、${api} と ${environment.image} ではない`);
  }
  if (workers.some(({ images }) => images !== workers[0]?.images)) {
    throw new Error("2 つの Worker の IMAGES が、同じ bucket ではない");
  }
  return workers.sort((a, b) => Number(a.kind === "api") - Number(b.kind === "api"));
}
