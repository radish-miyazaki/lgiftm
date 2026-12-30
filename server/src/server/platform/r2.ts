import { BitArray$BitArray, type BitArray, type List, List$Empty, List$NonEmpty } from "../../gleam.mjs";
import {
  type Download$,
  Download$NoObject,
  Download$Opened,
  Download$Unchanged,
  type Found$,
  Found$Found,
  Found$Missing,
  Listed$Listed,
  type Listed$,
  Object$Object,
  type Object$,
  type Outcome$,
  Outcome$Done,
  Outcome$Failed,
  Stored$Stored,
  type Stored$,
  Stored$Stored$etag,
  Stored$Stored$version,
  type Text$,
  Text$NotWritten,
  Text$Written,
} from "./r2.mjs";

type StoredObject = { etag: string; version: string; size: number };
type PutOptions = {
  httpMetadata: { contentType: string };
  customMetadata?: Record<string, string>;
  onlyIf?: Headers;
};
type GetOptions = { onlyIf: { etagMatches: string }; range?: { offset: number; length: number } };

export type Body = ReadableStream;
// R2Bucket のうち、使うものだけ
export type Bucket = {
  // onlyIf に合わないときは、置かずに null を返す
  put(key: string, value: ReadableStream | string, options: PutOptions): Promise<StoredObject | null>;
  // onlyIf に合わないときは、body のないものを返す
  get(key: string, options?: GetOptions): Promise<{ version: string; body?: ReadableStream } | null>;
  head(key: string): Promise<StoredObject | null>;
  delete(key: string | string[]): Promise<void>;
  list(options: { prefix: string; limit: number }): Promise<{ objects: { key: string; uploaded: Date }[] }>;
};

// 応答に使うもの。httpEtag は、引用符の付いた ETag
type ServedObject = { httpEtag: string; size: number };
export type ReadOnlyBucket = {
  // onlyIf に合わないときは、body のないものを返す
  get(key: string, options?: { onlyIf: Headers }): Promise<(ServedObject & { body?: ReadableStream }) | null>;
  head(key: string): Promise<ServedObject | null>;
};

// workers-types の read には、min がない
type Reader = {
  read(view: Uint8Array, options: { min: number }): Promise<{ value?: Uint8Array | undefined }>;
};

async function attempt<T>(run: () => Promise<T>): Promise<Outcome$<T>> {
  try {
    return Outcome$Done(await run());
  } catch (error) {
    // stack には内部のパスが入るので、渡さない
    return Outcome$Failed(String(error));
  }
}

const toStored = ({ etag, version, size }: StoredObject) => Stored$Stored(etag, version, size);

export const replace = (bucket: Bucket, key: string, body: Body, contentType: string): Promise<Outcome$<Stored$>> =>
  attempt(async () => {
    const stored = await bucket.put(key, body, { httpMetadata: { contentType } });
    if (!stored) throw new Error("条件を付けていないのに、置かれなかった");
    return toStored(stored);
  });

export const create = (
  bucket: Bucket,
  key: string,
  body: Body,
  contentType: string,
  metadata: List<[string, string]>,
): Promise<Outcome$<boolean>> =>
  attempt(async () => {
    const options = { httpMetadata: { contentType }, customMetadata: Object.fromEntries([...metadata]) };
    return (await bucket.put(key, body, { ...options, onlyIf: new Headers({ "if-none-match": "*" }) })) !== null;
  });

async function read(bucket: Bucket, key: string, stored: Stored$, range?: { offset: number; length: number }) {
  const onlyIf = { etagMatches: Stored$Stored$etag(stored) };
  const object = await bucket.get(key, { onlyIf, ...(range && { range }) });
  // 同じ中身で置き直されると ETag は変わらないので、version も比べる
  if (!object?.body || object.version !== Stored$Stored$version(stored)) {
    throw new Error("置いたものがないか、替わっている");
  }
  return object.body;
}

export const open = (bucket: Bucket, key: string, stored: Stored$): Promise<Outcome$<Body>> =>
  attempt(() => read(bucket, key, stored));

export const readRange = (
  bucket: Bucket,
  key: string,
  stored: Stored$,
  offset: number,
  length: number,
): Promise<Outcome$<BitArray>> =>
  attempt(async () => {
    const body = await read(bucket, key, stored, { offset, length });
    const reader: Reader = body.getReader({ mode: "byob" });
    const { value } = await reader.read(new Uint8Array(length), { min: length });
    if (value?.byteLength !== length) throw new Error("範囲が途中で終わった");
    return BitArray$BitArray(value);
  });

export const head = (bucket: Bucket, key: string): Promise<Outcome$<Found$<Stored$>>> =>
  attempt(async () => {
    const stored = await bucket.head(key);
    return stored ? Found$Found(toStored(stored)) : Found$Missing();
  });

export const readText = (bucket: Bucket, key: string): Promise<Outcome$<Text$>> =>
  attempt(async () => {
    const object = await bucket.get(key);
    return object ? Text$Written(await new Response(object.body ?? null).text()) : Text$NotWritten();
  });

export const writeText = (bucket: Bucket, key: string, text: string): Promise<Outcome$<undefined>> =>
  attempt(async () => {
    await bucket.put(key, text, { httpMetadata: { contentType: "text/plain; charset=utf-8" } });
    return undefined;
  });

export const list = (bucket: Bucket, prefix: string, limit: number): Promise<Outcome$<List<Listed$>>> =>
  attempt(async () => {
    const { objects } = await bucket.list({ prefix, limit });
    return objects.reduceRight(
      (rest, { key, uploaded }) => List$NonEmpty(Listed$Listed(key, Math.floor(uploaded.getTime() / 1000)), rest),
      List$Empty<Listed$>(),
    );
  });

export const removeMany = (bucket: Bucket, keys: List<string>): Promise<Outcome$<undefined>> =>
  attempt(async () => {
    await bucket.delete([...keys]);
    return undefined;
  });

export const remove = (bucket: Bucket, key: string): Promise<Outcome$<undefined>> =>
  attempt(async () => {
    await bucket.delete(key);
    return undefined;
  });

const toObject = ({ httpEtag, size }: ServedObject) => Object$Object(httpEtag, size);

export const download = (bucket: ReadOnlyBucket, key: string, ifNoneMatch: string): Promise<Outcome$<Download$>> =>
  attempt(async () => {
    const options = ifNoneMatch === "" ? undefined : { onlyIf: new Headers({ "if-none-match": ifNoneMatch }) };
    const object = await bucket.get(key, options);
    if (!object) return Download$NoObject();
    return object.body ? Download$Opened(toObject(object), object.body) : Download$Unchanged(toObject(object));
  });

export const inspect = (bucket: ReadOnlyBucket, key: string): Promise<Outcome$<Found$<Object$>>> =>
  attempt(async () => {
    const object = await bucket.head(key);
    return object ? Found$Found(toObject(object)) : Found$Missing();
  });
