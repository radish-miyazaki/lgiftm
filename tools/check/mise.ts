// mise のバージョンとハッシュは、インストールする workflow ごとに書いてあるので、全部が同じかをチェックする。
type Workflow = { path: string; text: string };

function readMise(text: string): string | undefined {
  const read = (key: string, value: string) =>
    [...text.matchAll(new RegExp(`^\\s*${key}: (.*)$`, "gm"))].map(([, found]) =>
      new RegExp(`^${value}$`).test(found!) ? found! : undefined,
    );
  const [version, ...versions] = read("VERSION", "\\d+\\.\\d+\\.\\d+");
  const [hash, ...hashes] = read("SHA256", "[0-9a-f]{64}");
  return version && hash && versions.length + hashes.length === 0 ? `${version} ${hash}` : undefined;
}

export function checkMise(workflows: Workflow[]): string[] {
  const found = workflows
    .filter(({ text }) => text.includes("jdx/mise"))
    .map(({ path, text }) => ({ path, mise: readMise(text) }));
  const unread = found.filter(({ mise }) => mise === undefined);
  if (unread.length > 0) return unread.map(({ path }) => `${path}: mise のバージョンとハッシュを読み取れない`);
  if (new Set(found.map(({ mise }) => mise)).size <= 1) return [];
  return found.map(({ path, mise }) => `${path}: mise のバージョンかハッシュが、ほかの workflow と違う（${mise}）`);
}
