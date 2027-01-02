// ビルド済みの Worker をデプロイする。workflow から呼ぶ。
import { spawn } from "node:child_process";
import { appendFile, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { type Api, createApi } from "../check-vulnerabilities/api.ts";
import { checkBuild } from "./build.ts";
import { createCloudflare, createQuery, type Run } from "./cf.ts";
import { chooseSample, chooseTarget, createConfirm, createConfirmImage } from "./confirm.ts";
import { deployAll, isSuccess, type Options } from "./deploy.ts";
import { createTrial } from "./trial.ts";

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

async function readMain(api: Api, repository: string): Promise<unknown> {
  const main = await api.get(`https://api.github.com/repos/${repository}/commits/main`);
  return typeof main === "object" && main !== null && "sha" in main ? main.sha : undefined;
}

// 戻す練習のために、100% にした後の確認を失敗させる
function rehearse(confirm: Options["confirm"]): Options["confirm"] {
  return async (expected, how) => {
    await confirm(expected, how);
    if (how === "public" && expected.commit !== undefined) throw new Error("練習のために失敗させた");
  };
}

try {
  const environment = read("WORKER");
  const repository = read("GITHUB_REPOSITORY");
  const commit = read("GITHUB_SHA");
  const isRehearsal = process.env["REHEARSE_FAILURE"] === "true";
  if (isRehearsal && environment !== STAGING) throw new Error("わざと失敗させる指定は、staging だけで使える");
  const api = createApi({ fetch, token: process.env["GITHUB_TOKEN"], wait: setTimeout });
  const run = createRun(await mkdtemp(join(tmpdir(), "deploy-")));

  const workers = await checkBuild(join(ROOT, ".cloudflare/output/v1"), environment);
  const outcome = await deployAll(
    workers.map((worker) => {
      const isApi = worker.kind === "api";
      const target = { ...chooseTarget(worker, process.env), worker, fetch, wait: setTimeout };
      const confirm = createConfirm(target);
      const sample = chooseSample(worker);
      const log = (message: string) => console.log(`${worker.name}: ${message}`);
      return {
        commit,
        database: worker.database,
        cloudflare: createCloudflare(worker.name, run, setTimeout),
        confirm: isRehearsal && isApi ? rehearse(confirm) : confirm,
        confirmImage: sample && createConfirmImage(target, sample),
        trial: createTrial(worker, {
          key: target.key,
          createQuery: createQuery(run),
          fetch,
          wait: setTimeout,
          now: Date.now,
          log,
        }),
        log,
      };
    }),
    { isLatest: async () => (await readMain(api, repository)) === commit, log: console.log },
  );
  if (process.env["GITHUB_OUTPUT"]) await appendFile(process.env["GITHUB_OUTPUT"], `outcome=${outcome}\n`);
  if (!isSuccess(outcome)) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : "デプロイに失敗した");
  process.exitCode = 1;
}
