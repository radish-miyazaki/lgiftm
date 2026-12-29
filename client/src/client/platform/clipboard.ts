let last = 0;

export function copy(text: string, onCopied: () => undefined, onFailed: () => undefined): undefined {
  const current = ++last;
  // 結果がすぐに届くと、前の結果を消した画面を描かないうちに、同じ文に戻る。
  // 文が変わらないと読み上げられないので、次に描くときまで待つ
  const report = (send: () => undefined) => () =>
    requestAnimationFrame(() => {
      if (current === last) send();
    });
  // 古いブラウザには、clipboard がない。関数の中で例外にして、失敗として扱う
  const write = async () => navigator.clipboard.writeText(text);
  void write().then(report(onCopied), report(onFailed));
}
