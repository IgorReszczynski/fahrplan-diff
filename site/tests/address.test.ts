import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_FILTERS, isAddress, readAddress, writeAddress, type Filters } from "../src/lib/address.ts";

test("place and filters survive the way into the address and back", () => {
  const filters: Filters = { dayType: "saturday", from: 22, to: 2, stop: "Testwil, Post & Kirche", mode: "bus", line: "N 7+", show: "gone" };
  const address = writeAddress(66, filters);
  assert.ok(address.startsWith("#66&"));
  assert.deepEqual(readAddress(address), { place: 66, filters, wrong: [] });
});

test("without filters the address is only the number, without a place only the day type", () => {
  assert.equal(writeAddress(66, NO_FILTERS), "#66");
  assert.equal(writeAddress(null, NO_FILTERS), "");
  assert.equal(writeAddress(null, { ...NO_FILTERS, dayType: "sunday", line: "7" }), "#tag=sonntag");
  assert.equal(readAddress("#tag=sonntag").filters.dayType, "sunday");
});

test("a wrong filter is named and not applied", () => {
  const { place, filters, wrong } = readAddress("#66&von=25&nur=alles&farbe=rot");
  assert.equal(place, 66);
  assert.deepEqual(filters, NO_FILTERS);
  assert.deepEqual(wrong, ["von=25", "nur=alles", "farbe=rot"]);
});

test("the skip link is no address of a place", () => {
  assert.ok(!isAddress("#inhalt"));
  for (const hash of ["", "#", "#66", "#66&von=5", "#tag=samstag"]) assert.ok(isAddress(hash), hash);
});
