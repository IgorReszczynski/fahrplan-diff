import assert from "node:assert/strict";
import { test } from "node:test";
import { MOST_SUGGESTIONS, suggest, type SearchEntry } from "../src/lib/search.ts";

const entry = (number: number, name: string, former: SearchEntry["former"] = []): SearchEntry => ({ number, name, canton: "Thurgau", former });
const entries = [
  entry(1, "Oberübungen"),
  entry(2, "Übungen", [{ name: "Alt-Testwil", split: true }]),
  entry(3, "Testwil", [{ name: "Alt-Testwil", split: true }, { name: "Hinterdorf", split: false }]),
];
const names = (text: string) => suggest(entries, text).map(({ name }) => name);

test("names that begin with the input come first", () => assert.deepEqual(names("übung"), ["Übungen", "Oberübungen"]));

test("«ue» and «u» also find «ü»", () => {
  assert.deepEqual(names("uebungen"), ["Übungen", "Oberübungen"]);
  assert.deepEqual(names("Ubungen"), ["Übungen", "Oberübungen"]);
});

test("a former name leads to today's municipality, a split one to all successors", () => {
  assert.deepEqual(suggest(entries, "hinter"), [{ number: 3, name: "Testwil", canton: "Thurgau", sentence: "Hinterdorf gehört heute zu Testwil" }]);
  assert.deepEqual(
    suggest(entries, "alt-test").map(({ name, sentence }) => [name, sentence]),
    [["Testwil", "Alt-Testwil wurde aufgeteilt."], ["Übungen", "Alt-Testwil wurde aufgeteilt."]],
  );
});

test("empty input and unknown names give nothing, and the list has a limit", () => {
  assert.deepEqual(names("  "), []);
  assert.deepEqual(names("xyz"), []);
  assert.equal(suggest(Array.from({ length: 30 }, (_, index) => entry(index, `Test ${index}`)), "test").length, MOST_SUGGESTIONS);
});
