export function error(message: string, detail: string): undefined {
  console.error(message, detail);
}

export function info(message: string, detail: string): undefined {
  console.info(message, detail);
}

export function warn(message: string, detail: string): undefined {
  console.warn(message, detail);
}

export const shorten = (text: string, length: number): string => text.slice(0, length);
