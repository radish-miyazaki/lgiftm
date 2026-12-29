// PKCE の決まりに合わせ、base64url にする
const encode = (bytes: Uint8Array) => bytes.toBase64({ alphabet: "base64url", omitPadding: true });

export const create = (): string => encode(crypto.getRandomValues(new Uint8Array(32)));

export const createByte = (): number => new DataView(crypto.getRandomValues(new Uint8Array(1)).buffer).getUint8(0);

export const hash = async (value: string): Promise<string> =>
  encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
