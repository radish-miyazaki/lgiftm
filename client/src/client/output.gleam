import gleam/int

const min_long_side = 240

const preview_long_side = 480

/// プレビューの幅と高さ。元の画像より大きくはしないが、小さすぎる画像は広げる
pub fn fit_preview(width: Int, height: Int) -> #(Int, Int) {
  let long_side = int.max(width, height)
  let to = int.clamp(long_side, min: min_long_side, max: preview_long_side)
  let scale = fn(side) {
    int.max(1, { side * to * 2 + long_side } / { long_side * 2 })
  }
  #(scale(width), scale(height))
}
