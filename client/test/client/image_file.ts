// image_file.gleam の結果を、テストで比べやすい形に直す。
import {
  BitArray$BitArray,
  Result$Error$0,
  Result$isOk,
  Result$Ok$0,
} from "../../build/dev/javascript/client/gleam.mjs";
import type { Gif } from "../../build/dev/javascript/client/client/gif/gif_reader.ts";
import {
  ImageFile$Gif$gif,
  ImageFile$isGif,
  ImageFile$Still$height,
  ImageFile$Still$width,
  handle,
  inspect as inspectFile,
  Limits$Limits,
} from "../../build/dev/javascript/client/client/image_file.mjs";
import { to_name } from "../../build/dev/javascript/client/client/platform/open_error.mjs";

export type ImageFileLimits = { gif: { pixels: number; frames: number }; stillPixels: number; aspectRatio: number };
type ImageFile =
  { kind: "gif"; gif: Gif } | { kind: "still"; width: number; height: number } | { kind: "failed"; reason: string };

// 本番と同じ上限で調べる
export const open = (bytes: Uint8Array): ImageFile =>
  handle<ImageFile>(
    BitArray$BitArray(bytes),
    (gif) => ({ kind: "gif", gif }),
    (width, height) => ({ kind: "still", width, height }),
    (reason) => ({ kind: "failed", reason }),
  );

export function inspect(bytes: Uint8Array, { gif, stillPixels, aspectRatio }: ImageFileLimits): ImageFile {
  const limits = Limits$Limits(gif.pixels, gif.frames, stillPixels, aspectRatio);
  const result = inspectFile(BitArray$BitArray(bytes), limits);
  if (!Result$isOk(result)) return { kind: "failed", reason: to_name(Result$Error$0(result)!) };
  const image = Result$Ok$0(result)!;
  if (ImageFile$isGif(image)) return { kind: "gif", gif: ImageFile$Gif$gif(image) };
  return { kind: "still", width: ImageFile$Still$width(image), height: ImageFile$Still$height(image) };
}
