//// 開いたファイルの種類と大きさを、中身から調べる。画素は展開しない

import client/gif/gif_reader.{type Gif}
import client/platform/open_error.{
  type OpenError, Broken, TooManyFrames, TooManyPixels, TooNarrow, Unsupported,
}
import client/source
import gleam/bit_array
import gleam/int
import gleam/result

pub type ImageFile {
  Gif(gif: Gif)
  Still(width: Int, height: Int)
}

/// 調べた結果ごとの処理を呼ぶ。failed に渡す名前は、open_error.from_name で戻せる
pub fn handle(
  bytes: BitArray,
  gif gif: fn(Gif) -> a,
  still still: fn(Int, Int) -> a,
  failed failed: fn(String) -> a,
) -> a {
  case inspect(bytes, limits) {
    Ok(Gif(gif: file)) -> gif(file)
    Ok(Still(width:, height:)) -> still(width, height)
    Error(error) -> failed(open_error.to_name(error))
  }
}

@internal
pub type Limits {
  Limits(
    gif_pixels: Int,
    gif_frames: Int,
    still_pixels: Int,
    /// 長辺が、短辺の何倍までか
    aspect_ratio: Int,
  )
}

const limits =
  Limits(
    gif_pixels: source.max_gif_pixels,
    gif_frames: source.max_gif_frames,
    still_pixels: source.max_still_pixels,
    aspect_ratio: source.max_aspect_ratio,
  )

@internal
pub fn inspect(
  bytes: BitArray,
  limits: Limits,
) -> Result(ImageFile, OpenError) {
  case bytes {
    <<"GIF8", _:bytes>> -> inspect_gif(bytes, limits)
    <<0x89, "PNG\r\n\u{1a}\n", rest:bytes>> ->
      check_still(read_png_size(rest), limits)
    <<0xff, 0xd8, 0xff, rest:bytes>> ->
      check_still(read_jpeg_size(rest), limits)
    <<"RIFF", _:bytes-size(4), "WEBP", rest:bytes>> ->
      check_still(read_webp_size(rest), limits)
    _ -> Error(Unsupported)
  }
}

fn inspect_gif(
  bytes: BitArray,
  limits: Limits,
) -> Result(ImageFile, OpenError) {
  let Limits(gif_pixels: max_pixels, gif_frames: max_frames, ..) = limits
  use gif <- result.try(
    gif_reader.read(bytes, max_pixels:, max_frames:)
    |> result.map_error(to_open_error),
  )
  let size = #(gif_reader.width(gif), gif_reader.height(gif))
  case is_narrow(size, limits) {
    True -> Error(TooNarrow)
    False -> Ok(Gif(gif:))
  }
}

fn to_open_error(error: gif_reader.GifError) -> OpenError {
  case error {
    gif_reader.NotGif -> Unsupported
    gif_reader.Truncated | gif_reader.Broken | gif_reader.NoFrames -> Broken
    gif_reader.TooManyPixels -> TooManyPixels
    gif_reader.TooManyFrames -> TooManyFrames
  }
}

// 幅と高さ
type Size =
  #(Int, Int)

fn check_still(
  size: Result(Size, Nil),
  limits: Limits,
) -> Result(ImageFile, OpenError) {
  case size {
    Error(Nil) | Ok(#(0, _)) | Ok(#(_, 0)) -> Error(Broken)
    Ok(#(width, height)) if width * height > limits.still_pixels ->
      Error(TooManyPixels)
    Ok(#(width, height) as size) ->
      case is_narrow(size, limits) {
        True -> Error(TooNarrow)
        False -> Ok(Still(width:, height:))
      }
  }
}

fn is_narrow(size: Size, limits: Limits) -> Bool {
  let #(width, height) = size
  int.max(width, height) > int.min(width, height) * limits.aspect_ratio
}

// 初めのブロックが、大きさを持つ
fn read_png_size(blocks: BitArray) -> Result(Size, Nil) {
  case blocks {
    <<_:bytes-size(8), width:size(32), height:size(32), _:bytes>> ->
      Ok(#(width, height))
    _ -> Error(Nil)
  }
}

// block は、始まりの 0xff の後ろから。大きさは、SOF のブロックにある。
// 写真の向きは反映しないので、表示では縦と横が入れ替わることがある
fn read_jpeg_size(block: BitArray) -> Result(Size, Nil) {
  case block {
    // ブロックの前には、0xff がいくつ続いてもよい
    <<0xff, rest:bytes>> -> read_jpeg_size(rest)
    // 画像のデータか終わりが、先に来た
    <<0xda, _:bytes>> | <<0xd9, _:bytes>> -> Error(Nil)
    <<marker, rest:bytes>> ->
      case is_sof(marker), rest {
        True, <<_:bytes-size(3), height:size(16), width:size(16), _:bytes>> ->
          Ok(#(width, height))
        True, _ -> Error(Nil)
        False, <<length:size(16), _:bytes>> ->
          case drop(rest, length) {
            Ok(<<0xff, next:bytes>>) -> read_jpeg_size(next)
            _ -> Error(Nil)
          }
        False, _ -> Error(Nil)
      }
    _ -> Error(Nil)
  }
}

fn is_sof(marker: Int) -> Bool {
  case marker {
    // 番号は同じ範囲だが、ほかの内容のブロック
    0xc4 | 0xc8 | 0xcc -> False
    _ -> 0xc0 <= marker && marker <= 0xcf
  }
}

fn drop(bytes: BitArray, count: Int) -> Result(BitArray, Nil) {
  bit_array.slice(bytes, count, bit_array.byte_size(bytes) - count)
}

fn read_webp_size(chunk: BitArray) -> Result(Size, Nil) {
  case chunk {
    <<
      "VP8 ",
      _:bytes-size(10),
      width:size(16)-little,
      height:size(16)-little,
      _:bytes,
    >> ->
      // 上の 2 ビットは、拡大の指定
      Ok(#(width % 0x4000, height % 0x4000))
    <<"VP8L", _:bytes-size(5), bits:size(32)-little, _:bytes>> ->
      Ok(#(bits % 0x4000 + 1, bits / 0x4000 % 0x4000 + 1))
    <<
      "VP8X",
      _:bytes-size(8),
      width:size(24)-little,
      height:size(24)-little,
      _:bytes,
    >> -> Ok(#(width + 1, height + 1))
    _ -> Error(Nil)
  }
}
