// 使っているパッケージとツールのバージョンを、リポジトリのファイルから読み取る。
import { posix } from "node:path";

export type Label = "npm" | "Hex" | "Node" | "pnpm" | "Erlang" | "Gleam" | "mise" | "GitHub Actions";
// commit は GitHub Actions だけにある
export type Target = { label: Label; name: string; version: string; commit?: string };
// unread は、読み取れなかった行。1 つでもあれば、調べ漏れになる
type Versions = { targets: Target[]; unread: string[] };

const NUMBERS = /^\d+(?:\.\d+)+$/;

function readLockfile(text: string): Versions {
  const [, list, ...others] = text.split(/^packages:\n/m);
  if (list === undefined || others.length > 0 || /^---/m.test(text)) return { targets: [], unread: ["packages"] };
  const packages = list.split(/^\S/m)[0]!;
  const targets: Target[] = [];
  const unread: string[] = [];
  for (const [line] of packages.matchAll(/^ {2}\S.*$/gm)) {
    const [, name, version] = /^ {2}'?(@?[^@\s']+)@(\d[^':()\s]*)'?:$/.exec(line) ?? [];
    if (name && version) targets.push({ label: "npm", name, version });
    else unread.push(line);
  }
  // 数え方を変えて、読み取った件数と照合する
  const count = packages.match(/^ {4}resolution: \{integrity: /gm)?.length ?? 0;
  if (count !== targets.length) unread.push(`resolution は ${count} 件、読み取れたのは ${targets.length} 件`);
  return { targets, unread };
}

function readManifest(text: string): Versions {
  const list = /^packages = \[\n([^]*?)^\]/m.exec(text)?.[1];
  if (list === undefined) return { targets: [], unread: ["packages"] };
  const targets: Target[] = [];
  const unread: string[] = [];
  for (const line of list.split("\n").filter((text) => text.trim() !== "")) {
    const [, name, version, source] =
      /^\s*\{ name = "(\w+)", version = "([^"]+)", .*\bsource = "(\w+)".*\},?$/.exec(line) ?? [];
    if (name && version && source === "hex") targets.push({ label: "Hex", name, version });
    else if (source !== "local") unread.push(line);
  }
  return { targets, unread };
}

const TOOLS = new Map<string, Label>([
  ["node", "Node"],
  ["pnpm", "pnpm"],
  ["erlang", "Erlang"],
  ["gleam", "Gleam"],
]);

function readTools(text: string): Versions {
  const targets: Target[] = [];
  const unread: string[] = [];
  for (const line of text.split("\n").filter((text) => !/^\s*(?:#.*)?$|^\[tools\]$/.test(text))) {
    const [, name = "", version = ""] = /^(\w+) = "([^"]+)"$/.exec(line) ?? [];
    const label = TOOLS.get(name);
    if (label && NUMBERS.test(version)) targets.push({ label, name, version });
    else unread.push(line);
  }
  return { targets, unread };
}

// 同じリポジトリの workflow の呼び出し。呼び出し先のファイルは、それ自体を読むので、ここでは調べない
const LOCAL_WORKFLOW = /^\s*uses: \.\/\.github\/workflows\/[\w-]+\.ya?ml$/;

function readWorkflow(text: string): Versions {
  const targets: Target[] = [];
  const unread: string[] = [];
  const isMise = text.includes("jdx/mise/releases");
  let hasMise = false;
  for (const line of text.split("\n").filter((text) => !/^\s*#/.test(text))) {
    if (/\buses["']?\s*:/.test(line) && !LOCAL_WORKFLOW.test(line)) {
      const [, name, commit, version] =
        /^\s*(?:- )?uses: ([\w.-]+\/[\w.-]+)(?:\/\S+)?@([0-9a-f]{40}) # v(\d+\.\d+\.\d+)$/.exec(line) ?? [];
      if (name && commit && version) targets.push({ label: "GitHub Actions", name, version, commit });
      else unread.push(line);
    }
    const [, key, version = ""] = /^\s*(node-version|VERSION): (.*)$/.exec(line) ?? [];
    if (key === undefined || (key === "VERSION" && !isMise)) continue;
    const label = key === "VERSION" ? "mise" : "Node";
    if (NUMBERS.test(version)) targets.push({ label, name: label.toLowerCase(), version });
    else unread.push(line);
    hasMise ||= label === "mise";
  }
  if (isMise && !hasMise) unread.push("mise のバージョンがない");
  return { targets, unread };
}

function readerOf(path: string): ((text: string) => Versions) | undefined {
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) return readWorkflow;
  const readers = new Map([
    ["pnpm-lock.yaml", readLockfile],
    ["manifest.toml", readManifest],
    ["mise.toml", readTools],
  ]);
  return readers.get(posix.basename(path));
}

export function readVersions(paths: string[], read: (path: string) => string): Versions {
  const targets = new Map<string, Target>();
  const unread: string[] = [];
  for (const path of paths) {
    const reader = readerOf(path);
    if (!reader) continue;
    const found = reader(read(path));
    unread.push(...found.unread.map((line) => `${path}: ${line.trim()}`));
    for (const target of found.targets) targets.set(JSON.stringify(target), target);
  }
  return { targets: [...targets.values()], unread };
}
