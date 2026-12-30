//// アップロードされた GIF の幅、高さ、コマ、ブロックの並びを、先頭から範囲ごとに確かめる

import core/limit
import gleam/bit_array
import gleam/int
import gleam/list
import gleam/result

/// 確かめ終わった GIF。finish だけが作る
pub opaque type Gif {
  Gif(width: Int, height: Int, frame_count: Int)
}

pub type GifError {
  /// GIF89a のシグネチャがない
  NotGif
  /// トレーラーまで読めない。最後でない範囲が短くて、先に進めないときも同じ
  Truncated
  /// トレーラーより後ろにバイトがある
  TrailingData
  /// エディタが書き出すブロックの並びと違う。offset は、違っていたバイトの位置
  UnexpectedByte(offset: Int)
  /// 論理画面に収まらないか、幅か高さが 0 のコマ。index は 0 から数える
  InvalidFrameArea(index: Int)
  InvalidDimensions(width: Int, height: Int)
  NoFrames
  TooManyFrames
}

/// 範囲をまたいで引き継ぐ、確かめ終わったところまでの値。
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

/// 読む前の値
pub const start =
  Progress(offset: 0, width: 0, height: 0, frame_count: 0, is_in_image: False)

// 範囲を読んだだけの値。上限も、コマの位置も確かめていない
type Section {
  Section(next: Progress, frames: List(Frame))
}

type Frame {
  Frame(x: Int, y: Int, width: Int, height: Int)
}

/// progress の位置から始まる範囲を確かめ、次の範囲に引き継ぐ値を返す。
/// 値の offset が file_size になれば、最後まで確かめ終わっている。
/// 最後でない範囲には、次のものが収まる長さが要る。足りないと、正しい GIF でも Truncated になることがある。
/// - ファイルの先頭の範囲: ヘッダー（13 バイト）、カラーテーブル（最大 768）、ループの指定（19）で、最大 800 バイト
/// - 続きの範囲: コマの先頭から、カラーテーブルと画像データの最初の 1 バイトまでで、最大 788 バイト
///
/// file_size は、ファイル全体の長さ。上限は確かめないので、呼ぶ前に limit.check_gif_size を通す
pub fn check_range(
  bytes: BitArray,
  progress: Progress,
  file_size: Int,
) -> Result(Progress, GifError) {
  use Section(next:, frames:) <- result.try(read(
    bytes,
    progress,
    file_size,
    limit.max_gif_frames,
  ))
  use _ <- result.try(check_dimensions(next.width, next.height))
  use _ <- result.map(check_frame_areas(frames, progress.frame_count, next))
  next
}

/// 最後まで確かめ終わった値から、GIF を作る
pub fn finish(progress: Progress, file_size: Int) -> Result(Gif, GifError) {
  let Progress(offset:, width:, height:, frame_count:, ..) = progress
  case frame_count {
    _ if offset != file_size -> Error(Truncated)
    0 -> Error(NoFrames)
    _ -> Ok(Gif(width:, height:, frame_count:))
  }
}

/// ファイル全体を 1 つの範囲として確かめる
pub fn check(bytes: BitArray) -> Result(Gif, GifError) {
  let file_size = bit_array.byte_size(bytes)
  use progress <- result.try(check_range(bytes, start, file_size))
  finish(progress, file_size)
}

pub fn width(gif: Gif) -> Int {
  gif.width
}

pub fn height(gif: Gif) -> Int {
  gif.height
}

pub fn frame_count(gif: Gif) -> Int {
  gif.frame_count
}

/// ログに書く文
pub fn describe(error: GifError) -> String {
  case error {
    NotGif -> "GIF89a で始まらない"
    Truncated -> "途中で終わっている"
    TrailingData -> "終わりの後ろに、余分なデータがある"
    UnexpectedByte(offset:) ->
      "位置 " <> int.to_string(offset) <> " のバイトが、書き出す形と違う"
    InvalidFrameArea(index:) ->
      "0 から数えて " <> int.to_string(index) <> " 番目のコマが、画面に収まらない"
    InvalidDimensions(width:, height:) ->
      "大きさが範囲の外: " <> int.to_string(width) <> "×" <> int.to_string(height)
    NoFrames -> "コマがない"
    TooManyFrames -> "コマが多すぎる"
  }
}

fn check_dimensions(width: Int, height: Int) -> Result(Nil, GifError) {
  let is_allowed = fn(side) {
    side >= limit.min_gif_side && side <= limit.max_gif_side
  }
  case is_allowed(width) && is_allowed(height) {
    True -> Ok(Nil)
    False -> Error(InvalidDimensions(width:, height:))
  }
}

fn check_frame_areas(
  frames: List(Frame),
  first_index: Int,
  screen: Progress,
) -> Result(Nil, GifError) {
  frames
  |> list.index_map(fn(frame, index) { #(frame, first_index + index) })
  |> list.try_each(fn(indexed) {
    let #(frame, index) = indexed
    let is_inside =
      frame.width > 0
      && frame.height > 0
      && frame.x + frame.width <= screen.width
      && frame.y + frame.height <= screen.height
    case is_inside {
      True -> Ok(Nil)
      False -> Error(InvalidFrameArea(index:))
    }
  })
}

const full_sub_block = 255

// コマの先頭から、画像データの最初の 1 バイトまでの、いちばん長い場合のバイト数。
// Graphic Control Extension が 8、Image Descriptor が 10、256 色のカラーテーブルが 768、
// LZW の最小符号サイズが 1、画像データが 1
const max_frame_head = 788

// 読んでいる範囲。end は、範囲の終わりの、ファイルの中での位置
type Range {
  Range(end: Int, file_size: Int, max_frames: Int)
}

// 次に読むもの。rest は、まだ読んでいないバイト
type Position {
  // 画像データのサブブロックの先頭
  InImage(rest: BitArray)
  // コマかトレーラーの先頭
  BetweenFrames(rest: BitArray)
}

type Block {
  // コマの、画像データの前まで
  FrameHead(frame: Frame, rest: BitArray)
  // ファイルの終わりか、続きを読むには範囲が足りない所。offset は、次に読む位置
  Stop(offset: Int)
}

// progress の続きから、ブロックの並びを読む。画像データは飛ばす。
// 小さいコマを大量に並べたファイルで時間を使わないように、コマが max_frames を超えたら、残りは読まない。
// 遅延時間、LZW の最小符号サイズ、フラグの予約ビットなど、並びに関わらない値は見ない
fn read(
  bytes: BitArray,
  progress: Progress,
  file_size: Int,
  max_frames: Int,
) -> Result(Section, GifError) {
  let from = progress.offset
  let end = from + bit_array.byte_size(bytes)
  let range = Range(end:, file_size:, max_frames:)
  use #(progress, position) <- result.try(case progress {
    Progress(offset: 0, ..) -> read_header(bytes, progress, range)
    Progress(is_in_image: True, ..) -> Ok(#(progress, InImage(bytes)))
    Progress(is_in_image: False, ..) -> Ok(#(progress, BetweenFrames(bytes)))
  })
  use section <- result.try(read_blocks(position, progress, [], range))
  // 範囲が短くて何も読めないときに、同じ所を読み続けないようにする
  case section.next.offset == from {
    True -> Error(Truncated)
    False -> Ok(section)
  }
}

fn read_header(
  bytes: BitArray,
  progress: Progress,
  range: Range,
) -> Result(#(Progress, Position), GifError) {
  case bytes {
    <<"GIF89a", width:16-little, height:16-little, flags, _:16, rest:bytes>> -> {
      use rest <- result.try(skip(rest, color_table_size(flags)))
      // 無限にくり返す Application Extension
      let loop = <<0x21, 0xff, 11, "NETSCAPE2.0", 3, 1, 0, 0, 0>>
      use rest <- result.map(expect(rest, loop, range))
      #(Progress(..progress, width:, height:), BetweenFrames(rest))
    }
    <<"GIF89a", _:bytes>> -> Error(Truncated)
    _ -> Error(NotGif)
  }
}

// 自分だけを末尾で呼ぶので、コマやサブブロックが多くても、スタックは増えない
fn read_blocks(
  position: Position,
  progress: Progress,
  frames: List(Frame),
  range: Range,
) -> Result(Section, GifError) {
  case position {
    InImage(rest: <<255, _:bytes-size(full_sub_block), rest:bytes>>) ->
      read_blocks(InImage(rest), progress, frames, range)
    InImage(rest:) ->
      case read_last_sub_block(rest, range) {
        Ok(Ended(rest:)) ->
          read_blocks(BetweenFrames(rest), progress, frames, range)
        Ok(Continued(offset:)) ->
          Ok(stop(Progress(..progress, offset:, is_in_image: True), frames))
        Error(error) -> Error(error)
      }
    BetweenFrames(rest:) ->
      case read_frame_head(rest, progress.frame_count, range) {
        Ok(FrameHead(frame:, rest:)) -> {
          let frame_count = progress.frame_count + 1
          let progress = Progress(..progress, frame_count:)
          read_blocks(InImage(rest), progress, [frame, ..frames], range)
        }
        Ok(Stop(offset:)) ->
          Ok(stop(Progress(..progress, offset:, is_in_image: False), frames))
        Error(error) -> Error(error)
      }
  }
}

fn stop(next: Progress, reversed_frames: List(Frame)) -> Section {
  Section(next:, frames: list.reverse(reversed_frames))
}

type ImageEnd {
  Ended(rest: BitArray)
  // 画像データは次の範囲に続く。offset は、次に読むサブブロックの位置
  Continued(offset: Int)
}

// 255 バイト未満にできるのは、最後のサブブロックだけ。その後ろに、終わりの 0 が続く
fn read_last_sub_block(
  rest: BitArray,
  range: Range,
) -> Result(ImageEnd, GifError) {
  let continue = fn(offset) {
    case !is_last(range) && offset < range.file_size {
      True -> Ok(Continued(offset:))
      False -> Error(Truncated)
    }
  }
  let offset = offset_of(rest, range)
  case rest {
    <<0, rest:bytes>> -> Ok(Ended(rest:))
    // 範囲の終わりをまたぐ
    <<255, _:bytes>> -> continue(offset + 1 + full_sub_block)
    <<size, _:bytes-size(size), 0, rest:bytes>> -> Ok(Ended(rest:))
    <<size, _:bytes-size(size), _, _:bytes>> ->
      Error(UnexpectedByte(offset: offset + 1 + size))
    _ -> continue(offset)
  }
}

fn read_frame_head(
  rest: BitArray,
  frame_count: Int,
  range: Range,
) -> Result(Block, GifError) {
  let offset = offset_of(rest, range)
  case rest {
    _ if range.end < range.file_size && offset + max_frame_head > range.end ->
      Ok(Stop(offset:))
    // トレーラー
    <<0x3b, _:bytes>> ->
      case offset + 1 < range.file_size {
        True -> Error(TrailingData)
        False -> Ok(Stop(offset: offset + 1))
      }
    <<>> -> Error(Truncated)
    _ if frame_count == range.max_frames -> Error(TooManyFrames)
    <<
      // Graphic Control Extension
      0x21,
      0xf9,
      4,
      // フラグ、遅延時間、透明色の番号
      _:32,
      // Graphic Control Extension の終わり
      0,
      // Image Descriptor
      0x2c,
      x:16-little,
      y:16-little,
      width:16-little,
      height:16-little,
      flags,
      rest:bytes,
    >> -> {
      // カラーテーブルの後に、LZW の最小符号サイズが 1 バイトある
      use rest <- result.try(skip(rest, color_table_size(flags) + 1))
      case rest {
        // 画像データが空
        <<0, _:bytes>> -> Error(UnexpectedByte(offset: offset_of(rest, range)))
        _ -> Ok(FrameHead(Frame(x:, y:, width:, height:), rest:))
      }
    }
    _ -> Error(find_frame_error(rest, range))
  }
}

// コマの先頭の形と違うときに、初めに違うバイトを探す
fn find_frame_error(rest: BitArray, range: Range) -> GifError {
  let result = {
    // Graphic Control Extension の先頭
    use rest <- result.try(expect(rest, <<0x21, 0xf9, 4>>, range))
    use rest <- result.try(skip(rest, 4))
    // その終わりの 0 と、Image Descriptor の先頭
    expect(rest, <<0, 0x2c>>, range)
  }
  case result {
    Ok(_) -> Truncated
    Error(error) -> error
  }
}

// カラーテーブルの長さ（バイト）。フラグの最上位ビットが 0 なら、テーブルはない
fn color_table_size(flags: Int) -> Int {
  case flags >= 0x80 {
    True -> 3 * int.bitwise_shift_left(2, flags % 8)
    False -> 0
  }
}

fn skip(rest: BitArray, size: Int) -> Result(BitArray, GifError) {
  case rest {
    <<_:bytes-size(size), rest:bytes>> -> Ok(rest)
    _ -> Error(Truncated)
  }
}

// expected のとおりに並んでいれば、その後ろを返す
fn expect(
  rest: BitArray,
  expected: BitArray,
  range: Range,
) -> Result(BitArray, GifError) {
  case expected, rest {
    <<byte, expected:bytes>>, <<actual, after:bytes>> if actual == byte ->
      expect(after, expected, range)
    <<_, _:bytes>>, <<_, _:bytes>> ->
      Error(UnexpectedByte(offset: offset_of(rest, range)))
    <<_, _:bytes>>, _ -> Error(Truncated)
    _, _ -> Ok(rest)
  }
}

// rest の先頭の、ファイルの中での位置
fn offset_of(rest: BitArray, range: Range) -> Int {
  range.end - bit_array.byte_size(rest)
}

fn is_last(range: Range) -> Bool {
  range.end >= range.file_size
}
