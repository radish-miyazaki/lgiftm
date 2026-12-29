import type { List } from "../../gleam.mjs";
import {
  type Exchange$,
  Exchange$Failed,
  Exchange$Received,
  type Reply$,
  Reply$Reply$body,
  Reply$Reply$headers,
  Reply$Reply$status,
} from "./http.mjs";
import type { Body } from "./r2.ts";

export type Request = globalThis.Request;
export type Response = globalThis.Response;
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 10_000;

export const method = (request: Request): string => request.method;

export const path = (request: Request): string => new URL(request.url).pathname;

export const search = (request: Request): string => new URL(request.url).search;

export const body = (request: Request): Body => request.body ?? new Blob().stream();

export const readHeader = (request: Request, name: string): string => request.headers.get(name) ?? "";

export const query = (request: Request, name: string): string => new URL(request.url).searchParams.get(name) ?? "";

export const hasQuery = (request: Request, name: string): boolean => new URL(request.url).searchParams.has(name);

export const toForm = (fields: List<[string, string]>): string => new URLSearchParams([...fields]).toString();

export async function exchange(
  fetch: Fetch,
  method: string,
  url: string,
  headers: List<[string, string]>,
  body: string,
): Promise<Exchange$> {
  try {
    const response = await fetch(url, {
      method,
      headers: [...headers],
      ...(body !== "" && { body }),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return Exchange$Received(response.status, await response.text());
  } catch (error) {
    // stack には内部のパスが入るので、渡さない
    return Exchange$Failed(String(error));
  }
}

const toInit = (reply: Reply$) => ({ status: Reply$Reply$status(reply), headers: [...Reply$Reply$headers(reply)] });

export const toResponse = (reply: Reply$): Response => new Response(Reply$Reply$body(reply) || null, toInit(reply));

export const stream = (reply: Reply$, body: Body): Response => new Response(body, toInit(reply));
