import { type List, List$Empty, List$NonEmpty } from "../../../build/dev/javascript/server/gleam.mjs";

export const listOf = <T>(...items: T[]): List<T> =>
  items.reduceRight<List<T>>((rest, item) => List$NonEmpty(item, rest), List$Empty());
