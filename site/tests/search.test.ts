import assert from "node:assert/strict";
import { test } from "node:test";
import { MOST_SUGGESTIONS, searchEntries, suggest } from "../src/lib/search.ts";

const place = (bfs_nr: number, name: string) => ({ bfs_nr, name, canton: "TG" as const });
const entries = searchEntries(
  [place(1, "Oberübungen"), place(2, "Übungen"), place(3, "Testwil")],
  [1, 2, 3, 3, 3, 3],
  [["Hinterdorf, Bahnhof", 2], ["Hinterdorf", 3], ["Testwil", 4], ["Übungen, Post", 5]],
  [{ name: "Alt-Testwil", number: 2, split: true }, { name: "Alt-Testwil", number: 3, split: false }],
  () => "Thurgau",
);
const names = (text: string) => suggest(entries, text).map(({ name, via }) => [name, via]);

test("municipalities whose name begins with the input come first, then other names", () => {
  assert.deepEqual(names("übungen"), [["Übungen", null], ["Testwil", "Übungen, Post"], ["Oberübungen", null]]);
});

test("«ue» and «u» also find «ü»", () => {
  assert.deepEqual(names("uebungen"), names("übungen"));
  assert.deepEqual(names("Ubungen"), names("übungen"));
});

test("a stop and a former name lead to the municipality of today, once per municipality", () => {
  assert.deepEqual(suggest(entries, "hinterdorf, b"), [{ number: 3, name: "Testwil", canton: "Thurgau", via: "Hinterdorf, Bahnhof", note: "Hinterdorf, Bahnhof", stop: 2 }]);
  assert.deepEqual(names("hinterdorf"), [["Testwil", "Hinterdorf"]]);
  assert.deepEqual(suggest(entries, "alt-test").map(({ name, note, stop }) => [name, note, stop]), [
    ["Testwil", "Alt-Testwil gehört heute zu Testwil", null],
    ["Übungen", "Alt-Testwil wurde aufgeteilt.", null],
  ]);
});

test("empty input and unknown names give nothing, and the list has a limit", () => {
  assert.deepEqual(names("  "), []);
  assert.deepEqual(names("xyz"), []);
  const many = searchEntries(Array.from({ length: 30 }, (_, index) => place(index, `Test ${index}`)), [], [], [], () => "Thurgau");
  assert.equal(suggest(many, "test").length, MOST_SUGGESTIONS);
});

test("a name for a municipality that does not exist is an error", () => {
  assert.throws(() => searchEntries([place(1, "Testwil")], [1], [["Nirgends", 5]], [], () => "Thurgau"), /Nirgends/);
  assert.throws(() => searchEntries([place(1, "Testwil")], [], [], [{ name: "Alt", number: 9, split: false }], () => "Thurgau"), /Alt/);
});
