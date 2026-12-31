import core/limit
import gleam/bit_array
import gleam/bytes_tree
import gleam/int
import gleam/list
import gleam/result
import server/image/gif
import server/platform/gif_blocks

const loop = <<0x21, 0xff, 11, "NETSCAPE2.0", 3, 1, 0, 0, 0>>

const trailer = <<0x3b>>

/// loop の後ろの位置。最初のコマはここから始まる
const first_frame = 32

/// 最初のコマの画像データの位置。frame_head を使ったとき
const first_data = 63

fn screen(width: Int, height: Int) -> BitArray {
  <<"GIF89a", width:16-little, height:16-little, 0, 0, 0>>
}

/// 画像データの前まで。カラーテーブルは 4 色
fn frame_head(x: Int, y: Int, width: Int, height: Int) -> BitArray {
  <<
    0x21, 0xf9, 4, 4, 5:16-little, 0, 0, 0x2c, x:16-little, y:16-little,
    width:16-little, height:16-little, 0x81, 0:size(96), 2,
  >>
}

fn frame(x: Int, y: Int, width: Int, height: Int) -> BitArray {
  <<frame_head(x, y, width, height):bits, 2, 0x4c, 1, 0>>
}

fn small_frame() -> BitArray {
  frame(0, 0, 16, 16)
}

/// 16×16 の GIF に、コマの部分だけを差し込む
fn with_frames(frames: BitArray) -> BitArray {
  <<screen(16, 16):bits, loop:bits, frames:bits, trailer:bits>>
}

fn sub_block(size: Int) -> BitArray {
  let data = list.repeat(<<7>>, size) |> bit_array.concat
  <<size, data:bits>>
}

fn repeat_frames(count: Int) -> BitArray {
  list.repeat(small_frame(), count)
  |> bytes_tree.concat_bit_arrays
  |> bytes_tree.to_bit_array
}

/// 幅、高さ、コマ数
fn check(bytes: BitArray) -> Result(#(Int, Int, Int), gif.GifError) {
  use gif <- result.map(gif.check(bytes))
  #(gif.width(gif), gif.height(gif), gif.frame_count(gif))
}

pub fn returns_dimensions_and_frame_count_test() {
  let frames = <<frame(0, 0, 40, 30):bits, frame(1, 2, 3, 4):bits>>
  let bytes = <<screen(40, 30):bits, loop:bits, frames:bits, trailer:bits>>
  assert check(bytes) == Ok(#(40, 30, 2))
}

pub fn reads_from_the_middle_of_a_buffer_test() {
  let bytes = with_frames(small_frame())
  let buffer = <<"before", bytes:bits, "after">>
  assert bit_array.slice(buffer, 6, bit_array.byte_size(bytes))
    |> result.map(check)
    == Ok(Ok(#(16, 16, 1)))
}

pub fn skips_color_tables_test() {
  // 下位 3 ビットが大きさを決める。ほかのビットは長さに関わらない
  let tables = [
    #(0x00, 0),
    #(0x01, 0),
    #(0x41, 0),
    #(0x80, 6),
    #(0x81, 12),
    #(0x87, 768),
    #(0x88, 6),
    #(0xa0, 6),
  ]
  use #(flags, length) <- list.each(tables)
  let table = list.repeat(<<0xff>>, length) |> bit_array.concat
  let global = <<
    "GIF89a",
    16:16-little,
    16:16-little,
    flags,
    0,
    0,
    table:bits,
    loop:bits,
    small_frame():bits,
    trailer:bits,
  >>
  assert check(global) == Ok(#(16, 16, 1))
}

/// カラーテーブルが table_length バイトのコマ
fn frame_with_table(flags: Int, table_length: Int, code_size: Int) -> BitArray {
  let table = list.repeat(<<0xff>>, table_length) |> bit_array.concat
  <<
    0x21, 0xf9, 4, 4, 5:16-little, 0, 0, 0x2c, 0:32, 16:16-little, 16:16-little,
    flags, table:bits, code_size, 2, 0x4c, 1, 0,
  >>
}

pub fn requires_a_color_table_and_its_code_size_for_each_frame_test() {
  // フラグの位置と、カラーテーブルの位置
  let flags_at = first_frame + 17
  let table_at = first_frame + 18
  // フラグ、カラーテーブルの長さ、色の番号のビット数。真ん中の 4 ビットは、長さに関わらない
  let tables = [
    #(0x81, 12, 2),
    #(0x82, 24, 3),
    #(0x83, 48, 4),
    #(0x84, 96, 5),
    #(0x85, 192, 6),
    #(0x86, 384, 7),
    #(0x87, 768, 8),
    #(0x89, 12, 2),
    #(0xa1, 12, 2),
    #(0xc1, 12, 2),
  ]
  list.each(tables, fn(table) {
    let #(flags, length, bits) = table
    use _, code_size <- int.range(0, 256, Nil)
    let expected = case code_size == bits {
      True -> Ok(#(16, 16, 1))
      False -> Error(gif.UnexpectedByte(offset: table_at + length))
    }
    assert check(with_frames(frame_with_table(flags, length, code_size)))
      == expected
    Nil
  })
  // カラーテーブルがないコマと、2 色のコマ
  use #(flags, length) <- list.each([
    #(0x00, 0),
    #(0x01, 0),
    #(0x07, 0),
    #(0x41, 0),
    #(0x80, 6),
  ])
  use code_size <- list.each([0, 1, 2, 8, 9, 255])
  assert check(with_frames(frame_with_table(flags, length, code_size)))
    == Error(gif.UnexpectedByte(offset: flags_at))
}

pub fn requires_a_color_table_and_its_code_size_after_the_first_frame_test() {
  let first = small_frame()
  let second = first_frame + bit_array.byte_size(first)
  let check = fn(frame) { check(with_frames(<<first:bits, frame:bits>>)) }
  assert check(frame_with_table(0x82, 24, 3)) == Ok(#(16, 16, 2))
  assert check(frame_with_table(0x00, 0, 2))
    == Error(gif.UnexpectedByte(offset: second + 17))
  assert check(frame_with_table(0x82, 24, 2))
    == Error(gif.UnexpectedByte(offset: second + 42))
}

pub fn rejects_other_files_test() {
  assert check(<<>>) == Error(gif.NotGif)
  assert check(<<"<svg></svg>">>) == Error(gif.NotGif)
  assert check(<<0x89, "PNG\r\n", 0x1a, "\n">>) == Error(gif.NotGif)
  assert check(<<"GIF87a", 0:size(800)>>) == Error(gif.NotGif)
}

pub fn rejects_dimensions_outside_the_limits_test() {
  let check = fn(width, height) {
    let frame = frame(0, 0, 1, 1)
    check(<<screen(width, height):bits, loop:bits, frame:bits, trailer:bits>>)
  }
  let min = limit.min_gif_side
  let max = limit.max_gif_side
  assert check(min, max) == Ok(#(min, max, 1))
  assert check(max, min) == Ok(#(max, min, 1))
  assert check(min - 1, max)
    == Error(gif.InvalidDimensions(width: min - 1, height: max))
  assert check(max + 1, max)
    == Error(gif.InvalidDimensions(width: max + 1, height: max))
  assert check(max, min - 1)
    == Error(gif.InvalidDimensions(width: max, height: min - 1))
  assert check(min, max + 1)
    == Error(gif.InvalidDimensions(width: min, height: max + 1))
}

pub fn checks_dimensions_before_frame_areas_test() {
  let frame = small_frame()
  assert check(<<screen(15, 16):bits, loop:bits, frame:bits, trailer:bits>>)
    == Error(gif.InvalidDimensions(width: 15, height: 16))
}

pub fn rejects_frame_counts_outside_the_limits_test() {
  let max = limit.max_gif_frames
  assert check(with_frames(<<>>)) == Error(gif.NoFrames)
  assert check(with_frames(repeat_frames(max))) == Ok(#(16, 16, max))
  assert check(with_frames(repeat_frames(max + 1))) == Error(gif.TooManyFrames)
}

pub fn stops_reading_after_too_many_frames_test() {
  let frames = repeat_frames(limit.max_gif_frames)
  assert check(with_frames(<<frames:bits, "broken">>))
    == Error(gif.TooManyFrames)
  // コマ数が上限ちょうどなら、足りないのはトレーラー
  assert check(<<screen(16, 16):bits, loop:bits, frames:bits>>)
    == Error(gif.Truncated)
}

pub fn rejects_frames_outside_the_screen_test() {
  let check = fn(x, y, width, height) {
    let frames = <<frame(0, 0, 1, 1):bits, frame(x, y, width, height):bits>>
    check(<<screen(640, 640):bits, loop:bits, frames:bits, trailer:bits>>)
  }
  let error = Error(gif.InvalidFrameArea(index: 1))
  assert check(0, 0, 640, 640) == Ok(#(640, 640, 2))
  assert check(639, 639, 1, 1) == Ok(#(640, 640, 2))
  assert check(639, 0, 2, 1) == error
  assert check(0, 639, 1, 2) == error
  assert check(65_535, 0, 65_535, 1) == error
  assert check(0, 65_535, 1, 65_535) == error
  assert check(0, 0, 0, 1) == error
  assert check(0, 0, 1, 0) == error
  assert gif.check(with_frames(frame(0, 0, 17, 16)))
    == Error(gif.InvalidFrameArea(index: 0))
}

pub fn rejects_every_truncated_length_test() {
  let head = frame_head(0, 0, 16, 16)
  let bytes =
    with_frames(<<head:bits, sub_block(255):bits, sub_block(3):bits, 0>>)
  assert check(bytes) == Ok(#(16, 16, 1))
  use _, length <- int.range(0, bit_array.byte_size(bytes), Nil)
  let expected = case length < 6 {
    True -> gif.NotGif
    False -> gif.Truncated
  }
  assert bit_array.slice(bytes, 0, length) |> result.map(check)
    == Ok(Error(expected))
  Nil
}

pub fn rejects_data_after_the_trailer_test() {
  let bytes = with_frames(small_frame())
  assert check(<<bytes:bits, 0>>) == Error(gif.TrailingData)
  assert check(<<bytes:bits, bytes:bits>>) == Error(gif.TrailingData)
}

pub fn rejects_other_extensions_test() {
  let comment = <<0x21, 0xfe, 2, "hi", 0>>
  let plain_text = <<0x21, 0x01, 12, 0:size(96), 0>>
  let check = fn(block) {
    check(with_frames(<<block:bits, small_frame():bits>>))
  }
  assert check(comment) == Error(gif.UnexpectedByte(offset: first_frame + 1))
  assert check(plain_text) == Error(gif.UnexpectedByte(offset: first_frame + 1))
  assert check(loop) == Error(gif.UnexpectedByte(offset: first_frame + 1))
  assert check(<<0>>) == Error(gif.UnexpectedByte(offset: first_frame))
}

pub fn requires_an_infinite_loop_test() {
  let check = fn(extension) {
    let frame = small_frame()
    check(<<screen(16, 16):bits, extension:bits, frame:bits, trailer:bits>>)
  }
  assert check(<<0x21, 0xff, 11, "NETSCAPE2.0", 3, 1, 1, 0, 0>>)
    == Error(gif.UnexpectedByte(offset: 29))
  assert check(<<>>) == Error(gif.UnexpectedByte(offset: 14))
}

pub fn requires_a_graphic_control_and_an_image_for_each_frame_test() {
  let check = fn(blocks) { check(with_frames(blocks)) }
  let control = <<0x21, 0xf9, 4, 4, 5:16-little, 0, 0>>
  let image = <<
    0x2c, 0:32, 16:16-little, 16:16-little, 0x81, 0:size(96), 2, 2, 0x4c, 1, 0,
  >>
  assert check(<<control:bits, image:bits>>) == Ok(#(16, 16, 1))
  assert check(image) == Error(gif.UnexpectedByte(offset: first_frame))
  assert check(<<control:bits, control:bits, image:bits>>)
    == Error(gif.UnexpectedByte(offset: first_frame + 8))
  assert check(<<0x21, 0xf9, 4, 4, 5:16-little, 0, 1, image:bits>>)
    == Error(gif.UnexpectedByte(offset: first_frame + 7))
}

pub fn allows_only_the_last_sub_block_to_be_short_test() {
  let check = fn(blocks) {
    check(with_frames(<<frame_head(0, 0, 16, 16):bits, blocks:bits>>))
  }
  let full = sub_block(255)
  assert check(<<full:bits, 0>>) == Ok(#(16, 16, 1))
  assert check(<<full:bits, full:bits, full:bits, 0>>) == Ok(#(16, 16, 1))
  assert check(<<full:bits, sub_block(1):bits, 0>>) == Ok(#(16, 16, 1))
  assert check(<<sub_block(254):bits, 0>>) == Ok(#(16, 16, 1))
  assert check(<<sub_block(254):bits, full:bits, 0>>)
    == Error(gif.UnexpectedByte(offset: first_data + 255))
  assert check(<<sub_block(1):bits, sub_block(1):bits, 0>>)
    == Error(gif.UnexpectedByte(offset: first_data + 2))
  assert check(<<0>>) == Error(gif.UnexpectedByte(offset: first_data))
}

/// range_bytes ずつに分けて、続きから確かめる
fn check_in_ranges(
  bytes: BitArray,
  range_bytes: Int,
) -> Result(#(Int, Int, Int), gif.GifError) {
  use gif <- result.map(continue(bytes, range_bytes, gif.start))
  #(gif.width(gif), gif.height(gif), gif.frame_count(gif))
}

fn continue(
  bytes: BitArray,
  range_bytes: Int,
  progress: gif.Progress,
) -> Result(gif.Gif, gif.GifError) {
  let size = bit_array.byte_size(bytes)
  let length = int.min(range_bytes, size - progress.offset)
  let assert Ok(range) = bit_array.slice(bytes, progress.offset, length)
  use next <- result.try(gif.check_range(range, progress, size))
  case next.offset < size {
    True -> continue(bytes, range_bytes, next)
    False -> gif.finish(next, size)
  }
}

/// いちばん大きいカラーテーブルと、長さの違う画像データを持つコマ
fn varied_frame(full_blocks: Int, last_block: Int) -> BitArray {
  let table = list.repeat(<<0x2c, 0x3b, 0>>, 256) |> bit_array.concat
  let last = case last_block {
    0 -> <<>>
    size -> sub_block(size)
  }
  let data = list.repeat(sub_block(255), full_blocks) |> bit_array.concat
  <<
    0x21, 0xf9, 4, 4, 5:16-little, 0, 0, 0x2c, 0:32, 16:16-little, 16:16-little,
    0x87, table:bits, 8, data:bits, last:bits, 0,
  >>
}

fn varied_gif() -> BitArray {
  with_frames(<<
    varied_frame(0, 1):bits,
    small_frame():bits,
    varied_frame(9, 0):bits,
    varied_frame(3, 254):bits,
    small_frame():bits,
    varied_frame(1, 7):bits,
  >>)
}

pub fn checks_ranges_split_anywhere_test() {
  let bytes = varied_gif()
  use _, range_bytes <- int.range(1000, bit_array.byte_size(bytes) + 1, Nil)
  assert check_in_ranges(bytes, range_bytes) == Ok(#(16, 16, 6))
  Nil
}

pub fn finds_the_same_errors_in_ranges_test() {
  let bytes = varied_gif()
  let size = bit_array.byte_size(bytes)
  use _, offset <- int.range(0, size, Nil)
  let assert Ok(before) = bit_array.slice(bytes, 0, offset)
  let assert Ok(after) = bit_array.slice(bytes, offset + 1, size - offset - 1)
  // 途中で切れたものと、1 バイトだけ違うもの
  assert check_in_ranges(before, 1000) == check(before)
  use value <- list.each([0, 0x3b, 0xff])
  let changed = <<before:bits, value, after:bits>>
  assert check_in_ranges(changed, 1000) == check(changed)
}

pub fn counts_frames_across_ranges_test() {
  let max = limit.max_gif_frames
  let check = fn(frames) { check_in_ranges(with_frames(frames), 1000) }
  assert check(repeat_frames(max)) == Ok(#(16, 16, max))
  assert check(repeat_frames(max + 1)) == Error(gif.TooManyFrames)
  let outside = frame(1, 0, 16, 16)
  assert check(<<repeat_frames(200):bits, outside:bits>>)
    == Error(gif.InvalidFrameArea(index: 200))
}

pub fn finishes_only_at_the_end_of_the_file_test() {
  let bytes = varied_gif()
  let size = bit_array.byte_size(bytes)
  let assert Ok(range) = bit_array.slice(bytes, 0, 2000)
  let assert Ok(progress) = gif.check_range(range, gif.start, size)
  assert gif.finish(progress, size) == Error(gif.Truncated)
}

// 800 バイトは、いちばん大きいカラーテーブルとループの指定まで。
// 788 バイトは、いちばん大きいカラーテーブルを持つコマの、画像データの最初の 1 バイトまで
pub fn reads_ranges_of_the_minimum_length_test() {
  let table = list.repeat(<<0>>, 768) |> bit_array.concat
  let bytes = <<
    "GIF89a",
    16:16-little,
    16:16-little,
    0x87,
    0,
    0,
    table:bits,
    loop:bits,
    varied_frame(1, 0):bits,
    trailer:bits,
  >>
  let size = bit_array.byte_size(bytes)
  let assert Ok(range) = bit_array.slice(bytes, 0, 800)
  let assert Ok(at_frame) = gif.check_range(range, gif.start, size)
  assert at_frame
    == gif_blocks.Progress(
      offset: 800,
      width: 16,
      height: 16,
      frame_count: 0,
      is_in_image: False,
    )
  let assert Ok(range) = bit_array.slice(bytes, 800, 788)
  assert gif.check_range(range, at_frame, size)
    == Ok(
      gif_blocks.Progress(
        ..at_frame,
        offset: 800 + 787 + 256,
        frame_count: 1,
        is_in_image: True,
      ),
    )
}

// 続きの範囲が、コマの先頭の途中で終わる
pub fn rejects_ranges_too_short_for_a_frame_head_test() {
  let bytes = with_frames(small_frame())
  let size = bit_array.byte_size(bytes)
  let at_frame =
    gif_blocks.Progress(..gif.start, offset: first_frame, width: 16, height: 16)
  let assert Ok(range) = bit_array.slice(bytes, first_frame, 10)
  assert gif.check_range(range, at_frame, size) == Error(gif.Truncated)
}

// 続きの範囲が、最後のサブブロックの途中で終わる
pub fn rejects_ranges_too_short_for_a_sub_block_test() {
  let head = frame_head(0, 0, 16, 16)
  let bytes = with_frames(<<head:bits, sub_block(200):bits, 0>>)
  let size = bit_array.byte_size(bytes)
  let in_image =
    gif_blocks.Progress(
      offset: first_data,
      width: 16,
      height: 16,
      frame_count: 1,
      is_in_image: True,
    )
  let assert Ok(range) = bit_array.slice(bytes, first_data, 100)
  assert gif.check_range(range, in_image, size) == Error(gif.Truncated)
}

pub fn finds_an_empty_image_at_any_split_test() {
  let table = list.repeat(<<0x2c, 0x3b, 0>>, 256) |> bit_array.concat
  let empty_frame = <<
    0x21, 0xf9, 4, 4, 5:16-little, 0, 0, 0x2c, 0:32, 16:16-little, 16:16-little,
    0x87, table:bits, 8, 0,
  >>
  let bytes =
    with_frames(<<
      varied_frame(6, 0):bits,
      empty_frame:bits,
      varied_frame(6, 0):bits,
    >>)
  let result = check(bytes)
  let assert Error(gif.UnexpectedByte(_)) = result
  use _, range_bytes <- int.range(1000, bit_array.byte_size(bytes) + 1, Nil)
  assert check_in_ranges(bytes, range_bytes) == result
  Nil
}

pub fn describe_test() {
  assert list.map(
      [
        gif.NotGif,
        gif.Truncated,
        gif.TrailingData,
        gif.UnexpectedByte(offset: 0),
        gif.InvalidFrameArea(index: 0),
        gif.InvalidDimensions(width: 1, height: 2),
        gif.NoFrames,
        gif.TooManyFrames,
      ],
      gif.describe,
    )
    == [
      "GIF89a で始まらない",
      "途中で終わっている",
      "終わりの後ろに、余分なデータがある",
      "位置 0 のバイトが、書き出す形と違う",
      "0 から数えて 0 番目のコマが、画面に収まらない",
      "大きさが範囲の外: 1×2",
      "コマがない",
      "コマが多すぎる",
    ]
}
