export function format(seconds: number): string {
  const date = new Date(seconds * 1000);
  // Date で表せないほど大きい
  if (Number.isNaN(date.getTime())) return "日時不明";
  const days = [date.getFullYear(), date.getMonth() + 1, date.getDate()].join("/");
  return `${days} ${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
}
