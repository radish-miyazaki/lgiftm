//// 画像を開けない理由。player.gleam は画面でしか動かないので、Web Worker でも読み込めるように分けている

pub type OpenError {
  Unsupported
  Broken
  TooManyBytes
  TooManyPixels
  TooManyFrames
  TooNarrow
  /// 決めた時間の内に終わらない
  TooSlow
  /// 画像を読む Web Worker を、読み込めないか、動かせない
  WorkerFailed
}

/// Web Worker から画面に渡すときの名前
pub fn to_name(error: OpenError) -> String {
  case error {
    Unsupported -> "unsupported"
    Broken -> "broken"
    TooManyBytes -> "too-many-bytes"
    TooManyPixels -> "too-many-pixels"
    TooManyFrames -> "too-many-frames"
    TooNarrow -> "too-narrow"
    TooSlow -> "too-slow"
    WorkerFailed -> "worker-failed"
  }
}

/// 知らない名前なら、Web Worker がおかしいとみなす
pub fn from_name(name: String) -> OpenError {
  case name {
    "unsupported" -> Unsupported
    "broken" -> Broken
    "too-many-bytes" -> TooManyBytes
    "too-many-pixels" -> TooManyPixels
    "too-many-frames" -> TooManyFrames
    "too-narrow" -> TooNarrow
    "too-slow" -> TooSlow
    _ -> WorkerFailed
  }
}
