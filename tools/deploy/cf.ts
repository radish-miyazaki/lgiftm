// cf を呼んで、Worker のバージョンとデプロイを操作する。cf の表示には account ID などが含まれるので、そのまま出力しない。
import { join } from "node:path";
import type { Cloudflare } from "./deploy.ts";
import type { Query } from "./trial-database.ts";

export type Result = { code: number | null; stdout: string; stderr: string };
// uploaded は、アップロードの結果として cf がファイルに書いた内容
export type Run = (args: string[]) => Promise<Result & { uploaded: string }>;

const MIGRATIONS = join(import.meta.dirname, "../../server/migrations");
const BOOKMARK = /^[0-9a-f]+(?:-[0-9a-f]+)+$/;
const ATTEMPTS = 3;
const INTERVAL = 2_000;
const VERSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const fields = (value: unknown): Record<string, unknown> => (isObject(value) ? value : {});
const readFlag = (value: unknown) => (typeof value === "boolean" ? value : undefined);

// 値を表示してよい項目。真偽値か数のときだけ出す
const SHOWN = ["enabled", "head_sampling_rate", "invocation_logs", "persist"];
// 応答の形が変わって、URL や ID が項目の名前になっても、出さないようにする
const NAME = /^[a-z][a-z_]{0,39}$/;

// ほかの項目は、値に何が入るか分からないので、名前だけを unknown に出す。名前の形も違えば、件数だけを unnamed に出す。
// sections は、別に読む項目
function readSampling(value: unknown, sections: string[] = []): Record<string, unknown> {
  const shown: Record<string, unknown> = {};
  const unknown: string[] = [];
  for (const [name, item] of Object.entries(fields(value))) {
    if (sections.includes(name)) continue;
    if (SHOWN.includes(name) && (typeof item === "boolean" || typeof item === "number")) shown[name] = item;
    else if (name === "destinations" && Array.isArray(item)) shown[name] = item.length;
    else unknown.push(name);
  }
  const names = unknown.filter((name) => NAME.test(name));
  const unnamed = unknown.length - names.length;
  return { ...shown, ...(names.length > 0 && { unknown: names }), ...(unnamed > 0 && { unnamed }) };
}

function readId(value: unknown): string {
  if (typeof value !== "string" || !VERSION_ID.test(value)) throw new Error("cf の応答に、バージョンの ID がない");
  return value;
}

// cf がファイルに書いた結果から、バージョンの ID を読み取る
function readUploaded(uploaded: string): string {
  const entries = uploaded.split("\n").map(parse).filter(isObject);
  return readId(entries.find((entry) => entry["type"] === "version-upload")?.["version_id"]);
}

// 失敗の原因のうち、HTTP の番号と Cloudflare のエラーの番号だけを取り出す
function describeFailure(stderr: string): string {
  for (const line of stderr.split("\n").reverse()) {
    const parsed = parse(line);
    const error = isObject(parsed) ? parsed["error"] : undefined;
    if (!isObject(error)) continue;
    const errors = Array.isArray(error["errors"]) ? error["errors"].filter(isObject) : [];
    const numbers = [error["status"], ...errors.map((item) => item["code"])].filter((n) => typeof n === "number");
    return numbers.length > 0 ? numbers.join("、") : "番号なし";
  }
  return "番号なし";
}

// 文に入れるのは、ここで決めた言葉と失敗の番号だけなので、ログに出してよい
export class CfError extends Error {}

const createCall = (run: Run) => async (name: string, args: string[]) => {
  const result = await run(args);
  if (result.code !== 0) throw new CfError(`${name}に失敗した（${describeFailure(result.stderr)}）`);
  return result;
};

// D1 の行を、列の名前と値の組にする
function readRows(value: unknown): Record<string, unknown>[] {
  const { columns, rows } = fields(value);
  if (!Array.isArray(columns) || !Array.isArray(rows)) throw new CfError("cf の応答に、D1 の列と行がない");
  return rows.map((row: unknown) => {
    if (!Array.isArray(row) || row.length !== columns.length) throw new CfError("D1 の行と列の数が違う");
    return Object.fromEntries(columns.map((name, index) => [String(name), row[index]]));
  });
}

// database は D1 の ID。値は「-」で始まることがあり、オプションと読み違えられないように、JSON で渡す。
// cf 1.4.0 の --local は d1 query に応答しないので、手元でも動く d1 raw を使う
export const createQuery =
  (run: Run) =>
  (database: string): Query =>
  async (statements) => {
    const batch = JSON.stringify(statements);
    const { stdout } = await createCall(run)("D1 の読み書き", ["d1", "raw", database, "--batch", batch]);
    const parsed = parse(stdout);
    const results = Array.isArray(parsed) ? parsed.map(fields) : [];
    if (results.length !== statements.length) throw new CfError("cf の応答に、D1 の結果がそろっていない");
    return results.map(({ success, results: table }) => {
      if (success !== true) throw new CfError("D1 の文が成功していない");
      return readRows(table);
    });
  };

export function createCloudflare(
  worker: string,
  run: Run,
  wait: (milliseconds: number) => Promise<unknown>,
): Cloudflare {
  const call = createCall(run);
  return {
    async current() {
      const { stdout } = await call("デプロイの取得", ["workers", "deployments", "list", "--worker", worker]);
      const parsed = parse(stdout);
      const deployments = isObject(parsed) ? parsed["deployments"] : undefined;
      // 先頭が、いまのデプロイ
      const latest: unknown = Array.isArray(deployments) ? deployments[0] : undefined;
      const versions = isObject(latest) && Array.isArray(latest["versions"]) ? latest["versions"].filter(isObject) : [];
      const full = versions.find((version) => version["percentage"] === 100);
      if (!full) throw new Error("100% でデプロイしているバージョンがない");
      return readId(full["version_id"]);
    },
    async settings() {
      // 一時的な失敗だけで、正常なバージョンを戻さないように、やり直す
      for (let attempt = 1; ; attempt++) {
        try {
          const { stdout } = await call("設定の取得", ["workers", "get", "--worker", worker]);
          const { subdomain, observability } = fields(parse(stdout));
          // cf は、応答を読めなくても、終了コード 0 で終わることがある
          if (!isObject(subdomain)) throw new Error("cf の応答に、設定がない");
          const { logs, traces, issues } = fields(observability);
          return {
            workersDev: readFlag(subdomain["enabled"]),
            previews: readFlag(subdomain["previews_enabled"]),
            logs: {
              ...readSampling(observability, ["logs", "traces", "issues"]),
              ...{ logs: readSampling(logs), traces: readSampling(traces), issues: readSampling(issues) },
            },
          };
        } catch (error) {
          if (attempt === ATTEMPTS) throw error;
          await wait(INTERVAL);
        }
      }
    },
    async bookmark(database) {
      const { stdout } = await call("復元地点の取得", ["d1", "time-travel", "get-bookmark", database]);
      const parsed = parse(stdout);
      const bookmark = isObject(parsed) ? parsed["bookmark"] : undefined;
      if (typeof bookmark !== "string" || !BOOKMARK.test(bookmark)) throw new Error("cf の応答に、復元地点がない");
      return bookmark;
    },
    async pending(database) {
      const { stdout } = await call("migration の取得", ["d1", "migrations", "list", database, "--dir", MIGRATIONS]);
      const parsed = parse(stdout);
      if (!Array.isArray(parsed)) throw new Error("cf の応答に、migration の一覧がない");
      return parsed.map((migration: unknown) => {
        const name = isObject(migration) ? migration["Name"] : undefined;
        if (typeof name !== "string") throw new Error("cf の応答に、migration の名前がない");
        return name;
      });
    },
    async migrate(database) {
      await call("migration の適用", ["d1", "migrations", "apply", database, "--dir", MIGRATIONS]);
    },
    async upload(commit) {
      const { uploaded } = await call("アップロード", [
        ...["workers", "versions", "create", "--prebuilt"],
        ...["--worker", worker, "--tag", commit],
      ]);
      return readUploaded(uploaded);
    },
    async place(shares) {
      // 合計が 100% かどうかは、cf の dry-run では分からない
      if (shares.reduce((sum, { percentage }) => sum + percentage, 0) !== 100)
        throw new Error("割合の合計が 100% ではない");
      const versions = shares.map(({ id, percentage }) => ({ version_id: id, percentage }));
      await call("デプロイ", [
        ...["workers", "deployments", "create", "--worker", worker],
        ...["--strategy", "percentage", "--versions", JSON.stringify(versions)],
      ]);
    },
  };
}
