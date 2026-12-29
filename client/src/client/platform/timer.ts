export function wait(milliseconds: number, onPassed: () => undefined): undefined {
  setTimeout(onPassed, milliseconds);
}
