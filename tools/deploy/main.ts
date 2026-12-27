// ビルド済みの Worker をデプロイする。workflow から呼ぶ。
import { spawn } from "node:child_process";
import { appendFile, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { createApi } from "../check-vulnerabilities/api.ts";
import { checkBuild } from "./build.ts";
import { createCloudflare, type Run } from "./cf.ts";
import { createConfirm } from "./confirm.ts";
import { deploy, type Options } from "./deploy.ts";
import { deployFirst } from "./first.ts";

const STAGING = "lgiftm-api-staging";
const ROOT = join(import.meta.dirname, "../..");
const CF = join(ROOT, "node_modules/.bin/cf");

function read(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`環境変数 ${name} がない`);
  return value;
}

function createRun(directory: string): Run {
  // cf には、必要な環境変数だけを渡す
  const env = {
    PATH: read("PATH"),
    HOME: directory,
    CI: "true",
    CF_SEND_TELEMETRY: "false",
    DO_NOT_TRACK: "1",
    CLOUDFLARE_API_TOKEN: read("CLOUDFLARE_API_TOKEN"),
    CLOUDFLARE_ACCOUNT_ID: read("CLOUDFLARE_ACCOUNT_ID"),
  };
  let count = 0;
  return async (args) => {
    const output = join(directory, `cf-${++count}.ndjson`);
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(CF, args, {
        env: { ...env, WRANGLER_OUTPUT_FILE_PATH: output },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 120_000,
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
      child.on("error", () => reject(new Error("cf を実行できない")));
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    });
    return { ...result, uploaded: await readFile(output, "utf8").catch(() => "") };
  };
}

// 戻す練習のために、100% にした後の確認を失敗させる。staging だけで使える
function rehearse(confirm: Options["confirm"], worker: string): Options["confirm"] {
  if (worker !== STAGING) throw new Error("わざと失敗させる指定は、staging だけで使える");
  return async (expected, how) => {
    await confirm(expected, how);
    if (how === "public" && expected.commit !== undefined) throw new Error("練習のために失敗させた");
  };
}

try {
  const worker = read("WORKER");
  const repository = read("GITHUB_REPOSITORY");
  const commit = read("GITHUB_SHA");
  const api = createApi({ fetch, token: process.env["GITHUB_TOKEN"], wait: setTimeout });
  const normal = createConfirm({ origin: read("WORKER_ORIGIN"), worker, fetch, wait: setTimeout });
  const confirm = process.env["REHEARSE_FAILURE"] === "true" ? rehearse(normal, worker) : normal;
  const isFirst = process.env["FIRST_DEPLOY"] === "true";
  if (isFirst && worker !== STAGING) throw new Error("最初のデプロイの指定は、staging だけで使える");
  await checkBuild(join(ROOT, ".cloudflare/output/v1"), worker);
  const run = createRun(await mkdtemp(join(tmpdir(), "deploy-")));
  const options: Omit<Options, "cloudflare"> = {
    commit,
    confirm,
    async isLatest() {
      const main = await api.get(`https://api.github.com/repos/${repository}/commits/main`);
      return typeof main === "object" && main !== null && "sha" in main && main.sha === commit;
    },
    log: console.log,
  };
  const outcome = isFirst
    ? await deployFirst(worker, run, options)
    : await deploy({ ...options, cloudflare: createCloudflare(worker, run) });
  if (process.env["GITHUB_OUTPUT"]) await appendFile(process.env["GITHUB_OUTPUT"], `outcome=${outcome}\n`);
  if (outcome === "restored" || outcome === "restore-failed") process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : "デプロイに失敗した");
  process.exitCode = 1;
}
