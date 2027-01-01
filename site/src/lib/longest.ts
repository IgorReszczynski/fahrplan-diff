const STEPS = [10, 14, 20];
const LONGEST = 30;

export function lengthStep(text: string): string {
  const longest = Math.max(...text.split(/[\s/-]+/).map((word) => word.length));
  return `words-${STEPS.find((limit) => longest <= limit) ?? LONGEST}`;
}
