import { type BitArray, BitArray$BitArray$data } from "../../gleam.mjs";
import {
  type GifError$,
  GifError$Broken,
  GifError$NoFrames,
  GifError$NotGif,
  GifError$TooManyFrames,
  GifError$TooManyPixels,
  GifError$Truncated,
  type Outcome$,
  Outcome$Failed,
  Outcome$Read,
} from "./gif_reader.mjs";
import * as reader from "./gif_reader.ts";

function toError(kind: reader.GifError["kind"]): GifError$ {
  switch (kind) {
    case "not-gif":
      return GifError$NotGif();
    case "truncated":
      return GifError$Truncated();
    case "broken":
      return GifError$Broken();
    case "no-frames":
      return GifError$NoFrames();
    case "too-many-pixels":
      return GifError$TooManyPixels();
    case "too-many-frames":
      return GifError$TooManyFrames();
  }
}

export function read(bytes: BitArray, pixels: number, frames: number): Outcome$ {
  const { buffer, byteOffset, byteLength } = BitArray$BitArray$data(bytes);
  const result = reader.read(new Uint8Array(buffer, byteOffset, byteLength), { pixels, frames });
  return "gif" in result ? Outcome$Read(result.gif) : Outcome$Failed(toError(result.error.kind));
}

export const width = (gif: reader.Gif): number => gif.width;
export const height = (gif: reader.Gif): number => gif.height;
