export function show(id: string): undefined {
  // もう見えていれば、動かさない
  document.getElementById(id)?.scrollIntoView({ block: "nearest" });
}
