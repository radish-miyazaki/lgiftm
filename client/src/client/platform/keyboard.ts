export function ignoreRepeatedEnter(): undefined {
  // Space は、離したときに押したことになるので、繰り返さない
  document.addEventListener("keydown", (event) => {
    if (event.repeat && event.key === "Enter") event.preventDefault();
  });
}
