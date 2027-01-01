const files = new Map<string, Promise<unknown>>();

async function read(name: string): Promise<unknown> {
  const response = await fetch(`/karte/${name}`);
  if (!response.ok) throw new Error(`${name}: ${response.status}`);
  return response.json();
}

export function file<T>(name: string): Promise<T> {
  const known = files.get(name);
  if (known) return known as Promise<T>;
  const loading = read(name);
  files.set(name, loading);
  loading.catch(() => files.delete(name));
  return loading as Promise<T>;
}

export function find<T extends Element>(selector: string, type: new () => T, root: ParentNode = document): T {
  const element = root.querySelector(selector);
  if (!(element instanceof type)) throw new Error(`Element fehlt: ${selector}`);
  return element;
}

export function element<K extends keyof HTMLElementTagNameMap>(name: K, className = "", ...content: (Node | string)[]): HTMLElementTagNameMap[K] {
  const created = document.createElement(name);
  if (className) created.className = className;
  created.append(...content);
  return created;
}
