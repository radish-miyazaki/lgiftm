//// 文字の動きの種類と、動いている途中の姿勢

import gleam/list
import gleam/string

/// 文字の出かた
pub type Entrance {
  NoEntrance
  Fade
  Zoom
  Slide
  /// 先頭から 1 文字ずつ増える
  OneByOne
}

/// 文字が出そろった後の、くり返す動き
pub type Loop {
  NoLoop
  Sway
  Blink
  Bounce
}

/// 編集で決めた位置、大きさ、傾きからの違い。
/// 文字全体の中心へ移し、y だけずらし、編集の傾きに angle を足して回し、scale を掛けた所に描く。
/// 中心と左端は、letters が途中でも、全部の文字で測る
pub type Pose {
  Pose(
    /// 画像の下へのずれ。文字の大きさに対する割合で、上にずれるときは負の数
    y: Float,
    scale: Float,
    /// 時計回りの度
    angle: Float,
    opacity: Float,
    /// 先頭から何文字まで見せるか。空白も数える
    letters: Int,
  )
}

// フェード、ズーム、スライドの長さ（1/100 秒）
const move_length = 40

// 1 文字ずつ出すときの、1 文字の長さ（1/100 秒）
const letter_length = 8

/// 揺れの 1 周の長さ（1/100 秒）
pub const sway_length = 120

/// 点滅の 1 周の長さ（1/100 秒）
pub const blink_length = 100

/// バウンドの 1 周の長さ（1/100 秒）
pub const bounce_length = 80

const zoom_start = 0.4

const sway_angle = 4.0

const bounce_height = 0.25

/// 文字が出そろうまでの長さ（1/100 秒）。文字を出す時間が短いときは、これより縮める
pub fn entrance_length(entrance: Entrance, text: String) -> Int {
  case entrance {
    NoEntrance -> 0
    Fade | Zoom | Slide -> move_length
    OneByOne -> letter_length * list.length(letter_counts(text))
  }
}

/// 出そろって、止まっている姿勢
pub fn settled(letters: Int) -> Pose {
  Pose(y: 0.0, scale: 1.0, angle: 0.0, opacity: 1.0, letters:)
}

/// progress は、0 より大きく 1 以下。初めは速く、終わりはゆっくり進む
pub fn fade(letters: Int, progress: Float) -> Pose {
  Pose(..settled(letters), opacity: ease(progress))
}

pub fn zoom(letters: Int, progress: Float) -> Pose {
  let scale = zoom_start +. { 1.0 -. zoom_start } *. ease(progress)
  Pose(..fade(letters, progress), scale:)
}

pub fn slide(letters: Int, progress: Float) -> Pose {
  Pose(..fade(letters, progress), y: 1.0 -. ease(progress))
}

/// turn は、1 周のどこまで進んだか。0 以上 1 未満で、0 のときは止まっている姿勢と同じ
pub fn sway(letters: Int, turn: Float) -> Pose {
  let side = case turn <. 0.5 {
    True -> sin_pi(turn *. 2.0)
    False -> 0.0 -. sin_pi(turn *. 2.0 -. 1.0)
  }
  Pose(..settled(letters), angle: sway_angle *. side)
}

pub fn bounce(letters: Int, turn: Float) -> Pose {
  let height = 4.0 *. turn *. { 1.0 -. turn }
  Pose(..settled(letters), y: 0.0 -. bounce_height *. height)
}

/// 1 文字ずつ出すときに、見せる文字の数を順に並べる。空白だけが増えても見た目は変わらないので、次の文字と一緒に出す
pub fn letter_counts(text: String) -> List(Int) {
  let letters = string.to_graphemes(text)
  let length = list.length(letters)
  use counts, letter, index <- list.index_fold(list.reverse(letters), [])
  case letter {
    " " -> counts
    _ -> [length - index, ..counts]
  }
}

fn ease(progress: Float) -> Float {
  let rest = 1.0 -. progress
  1.0 -. rest *. rest *. rest
}

// 標準ライブラリに sin がないので、sin(πx) を近い式で計算する。x は 0 以上 1 以下で、差は 0.002 より小さい
fn sin_pi(x: Float) -> Float {
  let product = x *. { 1.0 -. x }
  16.0 *. product /. { 5.0 -. 4.0 *. product }
}
