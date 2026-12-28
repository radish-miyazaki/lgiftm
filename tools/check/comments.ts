import type { ParserOptions } from "prettier";
import { parsers } from "prettier/plugins/babel";

// TypeScript か JavaScript のコードの、コメントを空白 1 つに置き換える。構文を読めなければ、例外になる
export function withoutComments(code: string): string {
  const { comments } = parsers["babel-ts"].parse(code, {} as ParserOptions) as {
    comments: { start: number; end: number }[];
  };
  return comments.reduceRight((rest, { start, end }) => `${rest.slice(0, start)} ${rest.slice(end)}`, code);
}
