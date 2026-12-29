export function restore(id: string): undefined {
  // フォーカスのあった要素が消えると、body に移っている
  if (document.activeElement === document.body) document.getElementById(id)?.focus({ preventScroll: true });
}

export function move(id: string): undefined {
  document.getElementById(id)?.focus();
}
