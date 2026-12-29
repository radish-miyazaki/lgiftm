import { type BitArray, BitArray$BitArray$data, type List } from "../../gleam.mjs";

export type GifFile = Blob;

export const create = (parts: List<BitArray>): GifFile => new Blob([...parts].map(toBytes), { type: "image/gif" });

// Blob は、ほかのスレッドと共有しているかもしれないメモリを受け取らないので、写す
function toBytes(part: BitArray) {
  const { buffer, byteOffset, byteLength } = BitArray$BitArray$data(part);
  return new Uint8Array(buffer, byteOffset, byteLength).slice();
}

export const byteSize = (file: GifFile): number => file.size;

let url = "";

export function createUrl(file: GifFile): string {
  // 前に作った GIF のメモリを空ける
  URL.revokeObjectURL(url);
  url = URL.createObjectURL(file);
  return url;
}
