let opened: HTMLDetailsElement[] = [];

addEventListener("beforeprint", () => {
  opened = [...document.querySelectorAll<HTMLDetailsElement>("details:not([open])")];
  for (const group of opened) group.open = true;
});

addEventListener("afterprint", () => {
  for (const group of opened) group.open = false;
  opened = [];
});
