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
