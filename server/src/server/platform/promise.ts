export type Promise<T> = globalThis.Promise<T>;

export const resolve = <T>(value: T): Promise<T> => globalThis.Promise.resolve(value);

export const chain = <A, B>(promise: Promise<A>, next: (value: A) => Promise<B>): Promise<B> => promise.then(next);
