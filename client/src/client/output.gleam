import core/limits

pub fn can_publish(gif: BitArray) -> Bool {
  limits.fits(byte_size(gif))
}

@external(javascript, "./output_ffi.ts", "byteSize")
pub fn byte_size(data: BitArray) -> Int
