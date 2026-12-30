//// GIF の、コマの一覧を読む。画素に展開するのは、TypeScript だけで行う

@external(javascript, "./gif_reader.ts", "Gif")
pub type Gif

pub type GifError {
  NotGif
  /// ブロックの途中で終わっている
  Truncated
  Broken
  NoFrames
  TooManyPixels
  TooManyFrames
}

/// pixels は 1 コマの画素の数、frames はコマの数の上限
pub fn read(
  bytes: BitArray,
  max_pixels pixels: Int,
  max_frames frames: Int,
) -> Result(Gif, GifError) {
  case do_read(bytes, pixels, frames) {
    Read(gif:) -> Ok(gif)
    Failed(error:) -> Error(error)
  }
}

@external(javascript, "./gif_reader_ffi.ts", "width")
pub fn width(gif: Gif) -> Int

@external(javascript, "./gif_reader_ffi.ts", "height")
pub fn height(gif: Gif) -> Int

@internal
pub type Outcome {
  Read(gif: Gif)
  Failed(error: GifError)
}

@external(javascript, "./gif_reader_ffi.ts", "read")
@internal
pub fn do_read(bytes: BitArray, pixels: Int, frames: Int) -> Outcome
