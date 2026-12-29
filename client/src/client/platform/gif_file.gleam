//// 書き出した GIF のファイル

@external(javascript, "./gif_file.ts", "GifFile")
pub type GifFile

/// parts をつなげると、1 つの GIF になる
@external(javascript, "./gif_file.ts", "create")
pub fn create(parts: List(BitArray)) -> GifFile

@external(javascript, "./gif_file.ts", "byteSize")
pub fn byte_size(file: GifFile) -> Int

/// ダウンロードに使う URL を作る。前に作った URL は、使えなくなる
@external(javascript, "./gif_file.ts", "createUrl")
pub fn create_url(file: GifFile) -> String
