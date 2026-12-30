export function takeQuery(name: string): string {
  const url = new URL(location.href);
  if (url.search === "") return "";
  const value = url.searchParams.get(name) ?? "";
  url.search = "";
  // path だけを渡すと、// で始まるときに、ほかのホスト名とみなされて例外が出る
  history.replaceState(null, "", url);
  return value;
}

export function open(url: string): undefined {
  location.assign(url);
}

export function listenRestored(onRestored: () => undefined): undefined {
  addEventListener("pageshow", ({ persisted }) => {
    if (persisted) onRestored();
  });
}

export function confirmLeaving(isNeeded: boolean): undefined {
  globalThis.onbeforeunload = isNeeded ? (event) => event.preventDefault() : null;
}
