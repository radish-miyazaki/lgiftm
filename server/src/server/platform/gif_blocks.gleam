//// GIF のブロックの並びを、範囲ごとに、前の範囲の続きから読む

/// 範囲をまたいで引き継ぐ、読み終わったところまでの値。
/// offset は、次に読む位置。is_in_image なら、そこは画像データのサブブロックの先頭
pub type Progress {
  Progress(
    offset: Int,
    width: Int,
    height: Int,
    frame_count: Int,
    is_in_image: Bool,
  )
}

pub type Frame {
  Frame(x: Int, y: Int, width: Int, height: Int)
}

/// 範囲を読んだ結果。Result の中身は、TypeScript の実装と型が違っても見つからないので、専用の型にする
pub type Reading {
  /// 読んだだけの値。画面の大きさも、コマの位置も確かめていない
  Section(next: Progress, frames: List(Frame))
  Invalid(reason: BlockError)
}

pub type BlockError {
  /// GIF89a のシグネチャがない
  NotGif
  /// トレーラーまで読めない。最後でない範囲が短くて、先に進めないときも同じ
  Truncated
  /// トレーラーより後ろにバイトがある
  TrailingData
  /// エディタが書き出す形と違う。offset は、違っていたバイトの位置
  UnexpectedByte(offset: Int)
  TooManyFrames
}

/// progress の続きから、ブロックの並びを読む。bytes は、progress の位置から始まる範囲。
/// 小さいコマを大量に並べたファイルで時間を使わないように、コマが max_frames を超えたら、残りは読まない。
/// どのコマにも、カラーテーブルと、その色の数に合う LZW の最小符号サイズが要る。
/// 遅延時間やフラグの予約ビットなど、並びに関わらない値は見ない。
///
/// 最後でない範囲には、次のものが収まる長さが要る。足りないと、正しい GIF でも Truncated になることがある。
/// - ファイルの先頭の範囲: ヘッダー（13 バイト）、カラーテーブル（最大 768）、ループの指定（19）で、最大 800 バイト
/// - 続きの範囲: コマの先頭から、カラーテーブルと画像データの最初の 1 バイトまでで、最大 788 バイト
@external(javascript, "./gif_blocks.ts", "read")
pub fn read(
  bytes: BitArray,
  progress: Progress,
  file_size: Int,
  max_frames: Int,
) -> Reading
