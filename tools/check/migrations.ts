// 列やテーブルを削除する migration を検出するチェックは、まだない。
// それまでは、SQL のファイルを追加できないようにする。
export function checkMigrations(files: string[]): string[] {
  return files
    .filter((path) => path.toLowerCase().endsWith(".sql"))
    .map((path) => `${path}: SQL のファイルを追加する前に、migration のチェックを作る`);
}
