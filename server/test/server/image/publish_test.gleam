import core/limit
import gleam/list
import server/image/publish.{InvalidRequestKey, InvalidSize, UnknownPhrase}

const request_key = "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d"

pub fn draft_test() {
  let assert Ok(_) =
    publish.draft(
      7,
      request_key:,
      phrase: "ship-it",
      bytes: limit.max_gif_bytes,
    )
}

pub fn invalid_request_key_test() {
  let keys = [
    "",
    "0F8B1C2D-3E4F-4A5B-8C6D-7E8F9A0B1C2D",
    "0f8b1c2d3e4f4a5b8c6d7e8f9a0b1c2d",
    "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2",
    "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d0",
    "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2g",
    "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2 ",
    "0f8b1c2d-3e4f-4a5b-8c6d7-e8f9a0b1c2d",
    "0f8b1c2d_3e4f_4a5b_8c6d_7e8f9a0b1c2d",
    "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1-2d",
  ]
  use request_key <- list.each(keys)
  assert publish.draft(7, request_key:, phrase: "lgtm", bytes: 1)
    == Error(InvalidRequestKey)
}

pub fn unknown_phrase_test() {
  assert publish.draft(7, request_key:, phrase: "LGTM", bytes: 1)
    == Error(UnknownPhrase)
}

pub fn invalid_size_test() {
  assert publish.draft(7, request_key:, phrase: "lgtm", bytes: 0)
    == Error(InvalidSize(limit.Empty))
  let bytes = limit.max_gif_bytes + 1
  assert publish.draft(7, request_key:, phrase: "lgtm", bytes:)
    == Error(InvalidSize(limit.TooLarge(bytes:)))
}
