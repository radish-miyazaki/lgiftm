export type Promise<T> = globalThis.Promise<T>;

export const resolve = <T>(value: T): Promise<T> => globalThis.Promise.resolve(value);

export const chain = <A, B>(promise: Promise<A>, next: (value: A) => Promise<B>): Promise<B> => promise.then(next);

// stack には内部のパスが入るので、渡さない
export const rescue = <T>(promise: Promise<T>, convert: (reason: string) => T): Promise<T> =>
  promise.catch((error: unknown) => convert(String(error)));
