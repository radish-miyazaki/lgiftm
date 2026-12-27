import { type BitArray, BitArray$BitArray$data } from "../gleam.mjs";

export function byteSize(data: BitArray): number {
  return BitArray$BitArray$data(data).byteLength;
}
