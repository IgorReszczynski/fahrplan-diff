import { shownDifference } from "./format.ts";

export function provenWithoutLinks(all: number, withoutLinks: number, least: number): boolean {
  return Math.abs(withoutLinks) >= least && Math.sign(withoutLinks) === Math.sign(all) && Math.abs(withoutLinks) > Math.abs(shownDifference(withoutLinks, all));
}
