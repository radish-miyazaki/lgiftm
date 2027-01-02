//// 画像に載せる文字の設定。「元に戻す」で戻るのは、この中の値だけ

import core/phrase.{type Phrase, Lgtm}
import gleam/float

pub type Edit {
  Edit(phrase: Phrase, position: Position)
}

/// 文字の中心の位置。画像の左上を 0、右下を 1 とした割合で、画像の外には出ない
pub opaque type Position {
  Position(x: Float, y: Float)
}

/// LGTM を画像の中央に置く
pub const initial = Edit(phrase: Lgtm, position: Position(x: 0.5, y: 0.5))

/// 画像の外になる値は、いちばん近い端にする
pub fn new_position(x x: Float, y y: Float) -> Position {
  Position(x: float.clamp(x, 0.0, 1.0), y: float.clamp(y, 0.0, 1.0))
}

pub fn x(position: Position) -> Float {
  position.x
}

pub fn y(position: Position) -> Float {
  position.y
}

/// right と down は、画像の幅と高さに対する割合。左と上に動かすときは負の数
pub fn move(edit: Edit, right right: Float, down down: Float) -> Edit {
  let Position(x:, y:) = edit.position
  Edit(..edit, position: new_position(x: x +. right, y: y +. down))
}
