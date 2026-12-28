// GIF のコマを、頼まれた順に展開する。前のコマに重ねて作るので、戻るときは先頭からやり直す。

type Options<Screen, Picture> = {
  // 先頭から 1 コマずつ、画面の全体を返す
  decode: () => Iterator<Screen>;
  // 次のコマに進む前に、画面の写しを取る
  copy: (screen: Screen) => Picture;
  discard: (picture: Picture) => void;
  // 展開し直さずに済むように、残しておくコマの数
  capacity: number;
};

export function createFrames<Screen, Picture>({ decode, copy, discard, capacity }: Options<Screen, Picture>) {
  const kept = new Map<number, Picture>();
  let screens = decode();
  let next = 0;

  return function get(index: number): Picture {
    const picture = kept.get(index);
    if (picture !== undefined) return picture;
    if (index < next) {
      screens = decode();
      next = 0;
    }
    for (;;) {
      const { value, done } = screens.next();
      if (done) throw new RangeError(`${index} 番のコマがない`);
      if (next++ < index) continue;
      const copied = copy(value);
      kept.set(index, copied);
      // Map は、入れた順に並ぶ
      for (const [oldest, old] of kept) {
        if (kept.size <= capacity) break;
        kept.delete(oldest);
        discard(old);
      }
      return copied;
    }
  };
}
