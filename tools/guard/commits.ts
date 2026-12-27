// staged の変更と、送る commit を検査する。
import { type Allowlist, ALLOWLIST_PATH, checkPath, isGuardPath } from "./paths.ts";
import type { Git, GitObject } from "./git.ts";
import { checkContent, checkMessage, checkText, decode, loadAllowlist, type Problem, type Settings } from "./rules.ts";
import { Stop } from "./stop.ts";

type Change = { path: string; mode: string; blob: string; status: string };

const RAW = ["--raw", "-z", "--no-renames", "--no-abbrev", "--ignore-submodules=none"];
const isZero = (oid: string) => /^0+$/.test(oid);

// raw 形式を読む。commit の ID の行が来たら、group に知らせる。
function parseRaw(out: Buffer, group: (commit: string) => Change[]): void {
  const parts = out.toString("latin1").split("\0");
  parts.pop();
  let current: Change[] | undefined;
  for (let i = 0; i < parts.length; i++) {
    const header = /^([0-9a-f]{40,64})\b/.exec(parts[i]!);
    if (header) {
      current = group(header[1]!);
      continue;
    }
    const m = /^:\d{6} (\d{6}) [0-9a-f]+ ([0-9a-f]+) ([A-Z])\d*$/.exec(parts[i]!);
    const path = parts[++i];
    if (!m || path === undefined) throw new Stop("変更の一覧を読めません");
    current ??= group("");
    current.push({ mode: m[1]!, blob: m[2]!, status: m[3]!, path: Buffer.from(path, "latin1").toString("utf8") });
  }
}

const isFeature = (path: string) => !isGuardPath(path) && path !== ".gitignore";
const mixes = (paths: string[]) => paths.some(isGuardPath) && paths.some(isFeature);
const mixed = (paths: string[], hint = "") =>
  `検査の仕組みの変更（${paths.find(isGuardPath)}）に、ほかの変更（${paths.find(isFeature)}）が混ざっている。仕組みの変更を、先に別の branch で送る${hint}`;

function checkChanges(label: string, changes: Change[], own: Change[], allow: Allowlist): Problem[] {
  const problems: Problem[] = [];
  const at = (path: string) => `${label} ${JSON.stringify(path).slice(1, -1)}`;
  for (const c of changes) {
    if (c.status === "D") {
      if (c.path === ALLOWLIST_PATH) problems.push({ where: at(c.path), why: "許可リストは消せない" });
      if (Object.hasOwn(allow.pinned, c.path)) problems.push({ where: at(c.path), why: "変更しないと決めたファイルを消している" });
      continue;
    }
    if (c.status === "U") {
      problems.push({ where: at(c.path), why: "衝突が残っている" });
      continue;
    }
    const why = checkPath(c.path, c.mode, c.blob, allow);
    if (why) problems.push({ where: at(c.path), why });
  }
  if (mixes(own.map((c) => c.path))) problems.push({ where: label, why: mixed(own.map((c) => c.path)) });
  if (own.length > 1 && own.some((c) => c.path === ALLOWLIST_PATH && c.status !== "A")) {
    problems.push({ where: label, why: "許可リストの変更に、ほかの変更が混ざっている" });
  }
  return problems;
}

// 中身を 1 回ずつ調べる。
function checkBlobs(git: Git, label: string, changes: Change[], allow: Allowlist, settings: Settings, seen: Set<string>): Problem[] {
  const wanted = changes.filter((c) => {
    const skip = c.status === "D" || c.status === "U" || c.mode === "160000" || Object.hasOwn(allow.pinned, c.path) || seen.has(c.blob);
    if (!skip) seen.add(c.blob);
    return !skip;
  });
  const blobs = git.objects(wanted.map((c) => c.blob));
  return wanted.flatMap((c, i) => {
    git.deadline.left();
    const blob = blobs[i];
    if (!blob) throw new Stop("変更の中身を読めません");
    return checkContent(`${label} ${JSON.stringify(c.path).slice(1, -1)}`, blob.data, settings);
  });
}

const checkNames = (label: string, changes: Change[], settings: Settings) =>
  changes.filter((c) => c.status !== "D").flatMap((c) => checkText(`${label} のファイル名`, c.path, settings));

// merge の途中かどうかは、hook によっては git に聞いてもわからないので、呼び出し側が渡せる
export function checkStaged(git: Git, settings: Settings, isMerge = false): Problem[] {
  const head = git.try(["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
  const base = head.status === 0 ? head.out.toString("utf8").trim() : git.line(["hash-object", "-t", "tree", "/dev/null"]);
  const changes: Change[] = [];
  parseRaw(git.run(["diff-index", "--cached", ...RAW, base, "--"]), () => changes);
  const allow = loadAllowlist(git.objects([`:${ALLOWLIST_PATH}`])[0]?.data, settings);
  const merging = isMerge || git.try(["rev-parse", "-q", "--verify", "MERGE_HEAD"]).status === 0;
  return [
    ...checkChanges("staged", changes, merging || head.status !== 0 ? [] : changes, allow),
    ...checkNames("staged", changes, settings),
    ...checkBlobs(git, "staged", changes, allow, settings, new Set()),
  ];
}

// commit とタグの文章。本文のほか、名前と、決まったもの以外の見出しも見る。
function checkObjectText(label: string, object: GitObject, settings: Settings): Problem[] {
  const text = decode(object.data);
  if (text === undefined) return [{ where: label, why: "メッセージが UTF-8 ではない" }];
  const cut = text.indexOf("\n\n");
  const headers = (cut < 0 ? text : text.slice(0, cut)).replace(/\n /g, "\u0001").split("\n");
  const body = cut < 0 ? "" : text.slice(cut + 2);
  const problems = checkMessage(`${label} のメッセージ`, body, settings);
  for (const line of headers) {
    const [, key, value] = /^(\S+) ?([^]*)$/.exec(line) ?? [];
    if (key === "encoding") problems.push({ where: label, why: "メッセージが UTF-8 ではない" });
    else if (key === "author" || key === "committer" || key === "tagger") {
      const match = settings.phrases?.find(value!.replace(/<.*$/, ""));
      if (match) problems.push({ where: label, why: "名前に、手元の資料と同じ文章が入っている" });
    } else if (key && !["tree", "parent", "gpgsig", "gpgsig-sha256", "object", "type"].includes(key)) {
      problems.push(...checkText(`${label} の見出し`, value!.replaceAll("\u0001", "\n"), settings));
    }
  }
  return problems;
}

// tips から届き、known から届かない commit を、すべて 1 つずつ調べる。
// remote があるときは、それが送り先の正しい状態なので、全体の混ざりも確かめる。
export function checkCommits(git: Git, settings: Settings, tips: string[], known: string[] | undefined, remote?: { missing: boolean }): Problem[] {
  git.refuseGrafts();
  if (tips.length === 0) return [];
  const list = git
    .run(["rev-list", "--topo-order", "--reverse", "--parents", "--stdin"], [...tips, ...(known ?? []).map((o) => `^${o}`)].join("\n") + "\n")
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split(" "));
  const ids = list.map((l) => l[0]!);
  if (ids.length === 0) return [];

  const perParent = new Map<string, Change[][]>(ids.map((id) => [id, []]));
  parseRaw(git.run(["diff-tree", "--stdin", "-r", "-m", "--root", ...RAW], ids.join("\n") + "\n"), (id) => {
    const groups = perParent.get(id);
    if (!groups) throw new Stop("変更の一覧を読めません");
    groups.push([]);
    return groups.at(-1)!;
  });
  const objects = git.objects(ids);
  const allowlists = git.objects(ids.map((id) => `${id}:${ALLOWLIST_PATH}`));

  const seen = new Set<string>();
  const problems: Problem[] = [];
  const union = new Set<string>();
  list.forEach(([id, ...parents], i) => {
    git.deadline.left();
    const label = id!.slice(0, 9);
    const object = objects[i];
    if (object?.type !== "commit") throw new Stop("commit を読めません");
    const allow = loadAllowlist(allowlists[i]?.data, settings);
    const groups = perParent.get(id!)!;
    const changes = [...new Map(groups.flat().map((c) => [`${c.path}\0${c.blob}\0${c.mode}\0${c.status}`, c])).values()];
    // merge では、どの親とも違うものだけを、その commit 自身の変更とみなす
    // 最初の commit は、何もない所にすべてを置くので、混ざりを見ない
    const own = parents.length === 0 ? [] : parents.length > 1 ? (groups.length < parents.length ? [] : groups[0]!.filter((c) => groups.every((g) => g.some((o) => o.path === c.path)))) : changes;
    for (const c of own) union.add(c.path);
    problems.push(
      ...checkObjectText(label, object, settings),
      ...checkChanges(label, changes, own, allow),
      ...checkNames(label, changes, settings),
      ...checkBlobs(git, label, changes, allow, settings, seen),
    );
  });
  // 送り先にあるものがわかるときだけ、まとめて見ても混ざっていないことを確かめる
  if (remote && known && known.length > 0 && mixes([...union])) {
    problems.push({ where: "送る commit の全体", why: mixed([...union], remote.missing ? "。手元が古いときは、先に git fetch をする" : "") });
  }
  return problems;
}

// pre-push が受け取る行を調べる。
export function checkPush(git: Git, settings: Settings, url: string, input: string): Problem[] {
  const problems: Problem[] = [];
  const tips = new Set<string>();
  for (const line of input.split("\n").filter(Boolean)) {
    const [localRef, localOid, remoteRef, remoteOid, ...rest] = line.split(" ");
    if (!localRef || !localOid || !remoteRef || !remoteOid || rest.length > 0) throw new Stop("push の内容を読めません");
    if (isZero(localOid)) continue;
    problems.push(...checkText("送り先の名前", remoteRef.replace(/^refs\/(?:heads|tags)\//, ""), settings));
    let oid = localOid;
    for (;;) {
      const object = git.objects([oid])[0];
      if (object?.type === "commit") break;
      if (object?.type !== "tag") {
        problems.push({ where: remoteRef, why: "commit ではないものは送れない" });
        oid = "";
        break;
      }
      problems.push(...checkObjectText(remoteRef, object, settings));
      oid = /^object ([0-9a-f]+)$/m.exec(object.data.toString("latin1"))?.[1] ?? "";
      if (!oid) throw new Stop("タグを読めません");
    }
    if (oid) tips.add(oid);
  }
  const remote = remoteCommits(git, url);
  return [...problems, ...checkCommits(git, settings, [...tips], remote?.known, remote)];
}

// 送り先が持つ commit を、送り先に聞く。手元の追跡用の ref は、ずれていることがあるので使わない。
function remoteCommits(git: Git, url: string): { known: string[]; missing: boolean } | undefined {
  let out: Buffer;
  try {
    // 別の場所に読み替えられるときは、送り先のことがわからない
    if (git.line(["ls-remote", "--get-url", url]) !== url) return undefined;
    const result = git.try(["ls-remote", "--", url], undefined, 20_000);
    if (result.status !== 0) return undefined;
    out = result.out;
  } catch {
    git.deadline.left();
    return undefined;
  }
  const oids = [...new Set(out.toString("utf8").split("\n").filter(Boolean).map((l) => l.split("\t")[0]!))];
  const objects = git.objects(oids);
  return {
    known: objects.flatMap((o) => (o && (o.type === "commit" || o.type === "tag") ? [o.oid] : [])),
    missing: objects.includes(undefined),
  };
}
