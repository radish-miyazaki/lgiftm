// 画像に合う色を選ぶ。全部の色を 1 つのグループにし、元の色との差が最も減る所で、順に 2 つに分ける。

// 各色の上位 6 ビットが同じ画素は、1 つのセルにまとめて数える
const LEVEL_BITS = 6;
const LEVELS = 1 << LEVEL_BITS;
const DROPPED_BITS = 8 - LEVEL_BITS;
const CELLS = LEVELS ** 3;
// セルの番号から、赤、緑、青の段階を取り出すときにずらすビット数
const SHIFTS = [LEVEL_BITS * 2, LEVEL_BITS, 0];

// cells の start から end の手前まで。cut の段階で分けると、元の色との差の 2 乗の合計が gain だけ減る
type Group = { start: number; end: number; gain: number; shift: number; cut: number };

// targets が 0 でない画素に合う色を limit 個（255 以下）まで選び、RGB の 3 バイトずつで返す。
// targets には、画素ごとの色の番号を 1 から数えて書き込む
export function chooseColors(pixels: Uint8ClampedArray, targets: Uint8Array, limit: number): Uint8Array {
  const cellOf = (at: number) =>
    ((pixels[at]! >> DROPPED_BITS) << SHIFTS[0]!) |
    ((pixels[at + 1]! >> DROPPED_BITS) << SHIFTS[1]!) |
    (pixels[at + 2]! >> DROPPED_BITS);

  // セルごとの、画素の数と、赤、緑、青の合計
  const counts = new Uint32Array(CELLS);
  const sums = [new Uint32Array(CELLS), new Uint32Array(CELLS), new Uint32Array(CELLS)] as const;
  const used: number[] = [];
  for (let i = 0; i < targets.length; i++) {
    if (targets[i] === 0) continue;
    const at = i * 4;
    const cell = cellOf(at);
    if (counts[cell]!++ === 0) used.push(cell);
    sums[0][cell]! += pixels[at]!;
    sums[1][cell]! += pixels[at + 1]!;
    sums[2][cell]! += pixels[at + 2]!;
  }
  if (used.length === 0) return new Uint8Array(0);
  const cells = Uint32Array.from(used);

  function measure(start: number, end: number): Group {
    const best: Group = { start, end, gain: 0, shift: 0, cut: 0 };
    for (const shift of SHIFTS) {
      // 段階ごとの、画素の数と、赤、緑、青の合計
      const levels = new Float64Array(LEVELS * 4);
      for (let i = start; i < end; i++) {
        const cell = cells[i]!;
        const level = ((cell >> shift) & (LEVELS - 1)) * 4;
        levels[level]! += counts[cell]!;
        levels[level + 1]! += sums[0][cell]!;
        levels[level + 2]! += sums[1][cell]!;
        levels[level + 3]! += sums[2][cell]!;
      }
      let [count, red, green, blue] = [0, 0, 0, 0];
      for (let level = 0; level < levels.length; level += 4) {
        count += levels[level]!;
        red += levels[level + 1]!;
        green += levels[level + 2]!;
        blue += levels[level + 3]!;
      }
      const whole = (red * red + green * green + blue * blue) / count;

      let [n, r, g, b] = [0, 0, 0, 0];
      for (let cut = 1; cut < LEVELS; cut++) {
        const level = (cut - 1) * 4;
        n += levels[level]!;
        r += levels[level + 1]!;
        g += levels[level + 2]!;
        b += levels[level + 3]!;
        if (n === 0) continue;
        if (n === count) break;
        const low = (r * r + g * g + b * b) / n;
        const high = ((red - r) ** 2 + (green - g) ** 2 + (blue - b) ** 2) / (count - n);
        const gain = low + high - whole;
        if (gain > best.gain) Object.assign(best, { gain, shift, cut });
      }
    }
    return best;
  }

  // グループのセルを、分ける段階より下と上に並べ替え、上が始まる位置を返す
  function partition({ start, end, shift, cut }: Group): number {
    let middle = start;
    for (let i = start; i < end; i++) {
      const cell = cells[i]!;
      if (((cell >> shift) & (LEVELS - 1)) >= cut) continue;
      cells[i] = cells[middle]!;
      cells[middle++] = cell;
    }
    return middle;
  }

  const groups = [measure(0, cells.length)];
  while (groups.length < limit) {
    const group = groups.reduce((best, other) => (other.gain > best.gain ? other : best));
    if (group.gain === 0) break;
    const middle = partition(group);
    groups[groups.indexOf(group)] = measure(group.start, middle);
    groups.push(measure(middle, group.end));
  }

  const colors = new Uint8Array(groups.length * 3);
  const numbers = new Uint8Array(CELLS);
  for (const [i, { start, end }] of groups.entries()) {
    const members = cells.subarray(start, end);
    const count = members.reduce((total, cell) => total + counts[cell]!, 0);
    for (const [channel, sum] of sums.entries())
      colors[i * 3 + channel] = Math.round(members.reduce((total, cell) => total + sum[cell]!, 0) / count);
    for (const cell of members) numbers[cell] = i + 1;
  }
  for (let i = 0; i < targets.length; i++) if (targets[i] !== 0) targets[i] = numbers[cellOf(i * 4)]!;
  return colors;
}
