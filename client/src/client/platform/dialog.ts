function find(id: string): HTMLDialogElement | undefined {
  const element = document.getElementById(id);
  return element instanceof HTMLDialogElement ? element : undefined;
}

export function open(id: string): undefined {
  find(id)?.showModal();
}

export function close(id: string): undefined {
  find(id)?.close();
}
