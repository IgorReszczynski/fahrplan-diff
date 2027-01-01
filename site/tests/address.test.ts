import assert from "node:assert/strict";
import { test } from "node:test";
import { COUNTRY, NO_FILTERS, isAddress, namesOf, readAddress, writeAddress, type Level, type State } from "../src/lib/address.ts";

const at = (stop: string | null = null, direct = false): Level => ({ kind: "municipality", number: 66, direct, stop });
const plain = (level: Level, rest: Partial<State> = {}): State => ({ level, filters: NO_FILTERS, others: null, window: null, ...rest });
const saturday = { ...NO_FILTERS, dayType: "saturday" as const };

test("every state survives the way into the address and back", () => {
  const states: [string, State][] = [
    ["", plain(COUNTRY)],
    ["#TG", plain({ kind: "canton", code: "TG" })],
    ["#66", plain(at())],
    ["#66&halt=8503000", plain(at("8503000"))],
    ["#66&tag=samstag&mit=230,BE", plain(at(), { filters: saturday, others: [{ level: "municipality", id: 230 }, { level: "canton", id: "BE" }] })],
    ["#66&halt=8503000&mit=230", plain(at("8503000"), { others: [{ level: "municipality", id: 230 }] })],
    ["#66&mit=", plain(at(), { others: [] })],
    ["#mit=", plain(COUNTRY, { others: [] })],
    ["#66&offen=liste", plain(at(), { window: "list" })],
    ["#66&direkt=ja&offen=filter", plain(at(null, true), { window: "filter" })],
    ["#66&tag=samstag&direkt=ja&von=22&bis=2&verkehrsmittel=bus&linie=N+7%2B&nur=weg", plain(at(null, true), { filters: { ...saturday, from: 22, to: 2, mode: "bus", line: "N 7+", show: "gone" } })],
  ];
  for (const [address, state] of states) {
    assert.equal(writeAddress(state), address);
    assert.deepEqual(readAddress(address), { ...state, wrong: [] }, address);
  }
});

test("a wrong part is named and not applied", () => {
  assert.deepEqual(readAddress("#66&von=25&nur=alles&farbe=rot"), { ...plain(at()), wrong: ["von=25", "nur=alles", "farbe=rot"] });
  for (const wrong of ["mit=230,XX", "mit=230,230", "mit=230,0230", "offen=alles"]) assert.deepEqual(readAddress(`#66&${wrong}`), { ...plain(at()), wrong: [wrong] });
  assert.deepEqual(readAddress("#XX").wrong, ["XX"]);
});

test("a message names the parts of an address, never text from it", () => {
  const { wrong } = readAddress("#66&hinweis=Bitte+hier+anrufen&linie=&von=99&von=Gratis");
  assert.deepEqual(namesOf(wrong), ["unbekannte Angabe", "linie", "von"]);
  assert.deepEqual(namesOf(readAddress("#XX").wrong), ["unbekannte Angabe"]);
});

test("a comparison has no window beside it, and the filter window only belongs to connections", () => {
  assert.equal(readAddress("#66&mit=230&offen=liste").window, null);
  assert.equal(readAddress("#66&offen=filter").window, null);
});

test("the skip link is no address of a place", () => {
  assert.ok(!isAddress("#inhalt"));
  for (const hash of ["", "#", "#66", "#66&von=5", "#tag=samstag", "#mit=230"]) assert.ok(isAddress(hash), hash);
});
