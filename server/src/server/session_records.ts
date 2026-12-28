// セッションの行を、D1 で読み書きする。日時はどれも、1970 年からの秒数（UTC）。
import { type Database, run } from "./database.ts";

type Session = { hash: string; accountId: number; expiresAt: number };

// 前のセッションを消し、新しいセッションを作る。
// 発行を許されておらず、発行した画像もないアカウントなら、作らずに false を返す
export async function startSession(
  database: Database,
  { hash, accountId, expiresAt }: Session,
  { previousHash, now }: { previousHash: string; now: number },
): Promise<boolean> {
  const [, created] = await database.batch([
    database.prepare("DELETE FROM sessions WHERE hash = ?1 OR expires_at <= ?2").bind(previousHash, now),
    database
      .prepare(
        `INSERT INTO sessions (hash, account_id, expires_at)
         SELECT ?1, accounts.id, ?3 FROM accounts
         WHERE accounts.id = ?2
           AND (accounts.is_allowed = 1 OR EXISTS (
             SELECT 1 FROM images
             WHERE images.account_id = accounts.id AND images.published_at IS NOT NULL AND images.state <> 'deleting'
           ))
         RETURNING hash`,
      )
      .bind(hash, accountId, expiresAt),
  ]);
  return (created?.results.length ?? 0) > 0;
}

// 期限の切れていないセッションの、アカウントの ID を返す
export async function findSession(
  database: Database,
  { hash, now }: { hash: string; now: number },
): Promise<number | undefined> {
  const [row] = await run(database, "SELECT account_id FROM sessions WHERE hash = ?1 AND expires_at > ?2", hash, now);
  return row && Number(row["account_id"]);
}

export async function endSession(database: Database, hash: string): Promise<void> {
  await run(database, "DELETE FROM sessions WHERE hash = ?1", hash);
}
