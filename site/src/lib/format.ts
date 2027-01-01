const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

export function number(value: number): string {
  const [whole = "", decimal] = String(Math.round(value * 10) / 10).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, "’");
  return decimal === undefined ? grouped : `${grouped}.${decimal}`;
}

export function shownDifference(old: number, now: number): number {
  return Math.round((now - old) * 10) / 10;
}

export function date(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  const name = MONTHS[(month ?? 0) - 1];
  if (!year || !day || !name) throw new Error(`Kein Datum: ${iso}`);
  return `${day}. ${name} ${year}`;
}

export function list(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} und ${items.at(-1)}`;
}

const NATURAL = new Intl.Collator("de-CH", { numeric: true });

export function natural(a: string, b: string): number {
  return NATURAL.compare(a, b);
}
