// cf build の結果が、デプロイしようとしている Worker のもので、binding に必須の項目があるか、
// 静的アセットを使うなら画面が入っているかを確かめる。
import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "./cf.ts";

// cf build --mode に渡す値と、そのときの Worker の名前
const MODES = new Map([
  ["lgiftm-api-staging", "staging"],
  ["lgiftm-api", "production"],
]);

// 使ってよい binding の種類と、必須の項目
const BINDINGS = new Map<unknown, string | undefined>([
  ["version-metadata", undefined],
  ["d1", "id"],
  ["r2", "name"],
]);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

async function readObject(path: string): Promise<Record<string, unknown>> {
  const value = parse(await readFile(path, "utf8").catch(() => ""));
  if (!isObject(value)) throw new Error("ビルドの結果を読み取れない");
  return value;
}

function checkBindings(env: unknown): void {
  if (env === undefined) return;
  if (!isObject(env)) throw new Error("binding を読み取れない");
  for (const [name, binding] of Object.entries(env)) {
    const type = isObject(binding) ? binding["type"] : undefined;
    if (!isObject(binding) || !BINDINGS.has(type)) throw new Error(`使ってよい種類の binding ではない: ${name}`);
    const required = BINDINGS.get(type);
    if (required && !binding[required]) throw new Error(`binding に ${required} がない: ${name}`);
  }
}

export async function checkBuild(output: string, worker: string): Promise<void> {
  const expected = MODES.get(worker);
  if (!expected) throw new Error(`デプロイできる Worker ではない: ${worker}`);

  const { buildContext } = await readObject(join(output, "config.json"));
  const mode = isObject(buildContext) ? buildContext["mode"] : undefined;
  if (mode !== expected) throw new Error(`--mode ${expected} でビルドしていない`);

  const workers = await readdir(join(output, "workers")).catch(() => []);
  if (workers.length !== 1) throw new Error("ビルドした Worker が 1 つではない");
  const directory = join(output, "workers", workers[0]!);
  const { name, env, assets } = await readObject(join(directory, "worker.config.json"));
  if (name !== worker) throw new Error(`ビルドした Worker の名前が ${worker} ではない`);
  checkBindings(env);
  // 入口の index.html がないと、cf build は画面のビルドを省いて成功する
  for (const file of assets === undefined ? [] : ["index.html", "_headers"]) {
    await access(join(directory, "assets", file)).catch(() => {
      throw new Error(`静的アセットに ${file} がない`);
    });
  }
}
