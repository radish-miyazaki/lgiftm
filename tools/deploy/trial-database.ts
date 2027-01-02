// staging で発行を試すための SQL。書き換えるのは、試すときだけに使うアカウントの行だけ。
// 途中で止まったか、応答だけが届かなかったときに、同じ文をもう一度流しても、結果が変わらない形にする。

// 値は、SQL に混ぜずに params で渡す
export type Statement = { sql: string; params?: string[] };
export type Row = Record<string, unknown>;
// 文を順に流し、文ごとに行を返す
export type Query = (statements: Statement[]) => Promise<Row[][]>;

// GitHub の ID は正の数なので、この番号の人はログインできない
const ACCOUNT = -1;
// 準備から、発行を試し終えるまでに、使いうる時間より長くする
const SESSION_SECONDS = 1800;

// API が発行を断る理由のうち、運営者の操作か自動の仕組みで起きるもの
export const BLOCKS = ["not-allowed", "stopped", "total-limit-reached", "daily-limit-reached"] as const;
export type Block = (typeof BLOCKS)[number];

// 発行が断られる理由を返す。bytes は、発行する GIF の長さ。アカウントの行は、なければ begin が作るので、断られる理由にしない
export async function readBlocks(query: Query, bytes: number): Promise<Block[]> {
  const [rows] = await query([
    {
      sql: `SELECT
        coalesce((SELECT accounts.is_allowed FROM accounts WHERE accounts.id = ${ACCOUNT}), 1) = 0 AS "not-allowed",
        settings.is_stopped = 1 OR settings.stopped_until > unixepoch() AS "stopped",
        usage_total.bytes + ${bytes} > settings.total_bytes_limit AS "total-limit-reached",
        settings.daily_image_limit < 1 AS "daily-limit-reached"
      FROM settings, usage_total`,
    },
  ]);
  if (!rows) throw new Error("D1 の結果がない");
  const [row] = rows;
  // 上限の設定がない間は、API が stopped の理由で断る
  if (!row) return ["stopped"];
  return BLOCKS.filter((name) => {
    const value = row[name];
    if (value !== 0 && value !== 1) throw new Error("D1 の結果の形が違う");
    return value === 1;
  });
}

// 先にセッションを消し、片付けた後に新しい発行が始まらないようにする。
// 削除中の画像は、日時を新しくすると、1 時間ごとの片付けがいつまでも消せなくなるので、書き換えない
const CLEAN: Statement[] = [
  { sql: `DELETE FROM sessions WHERE account_id = ${ACCOUNT}` },
  {
    sql: `UPDATE images SET state = 'deleting', state_changed_at = unixepoch()
      WHERE account_id = ${ACCOUNT} AND state <> 'deleting'`,
  },
  { sql: `DELETE FROM usage_daily WHERE account_id = ${ACCOUNT}` },
];

export async function clean(query: Query): Promise<void> {
  await query(CLEAN);
}

// 前回の残りを片付けてから、セッションを作る。hash は、Cookie の値の SHA-256
export async function begin(query: Query, hash: string): Promise<void> {
  const results = await query([
    ...CLEAN,
    // 運営者が許可を外していたら、戻さない
    { sql: `INSERT INTO accounts (id, is_allowed) VALUES (${ACCOUNT}, 1) ON CONFLICT DO NOTHING` },
    {
      sql: `INSERT INTO sessions (hash, account_id, expires_at)
        VALUES (?1, ${ACCOUNT}, unixepoch() + ${SESSION_SECONDS}) RETURNING account_id`,
      params: [hash],
    },
  ]);
  if (results.at(-1)?.[0]?.["account_id"] !== ACCOUNT) throw new Error("セッションを作れない");
}
