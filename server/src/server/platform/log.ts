export function error(message: string, detail: string): undefined {
  console.error(message, detail);
}

export const shorten = (text: string, length: number): string => text.slice(0, length);
