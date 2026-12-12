import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, localDateString, localTimeString, localToUtc, utcToLocalParts, weekdayOf, isValidTimeZone } from "../src/domain/booking/time";
import { computeSlots, findSlot, type SlotInput } from "../src/domain/booking/slots";

test("local → UTC in a fixed-offset zone (Asia/Kolkata, +05:30)", () => {
  const d = localToUtc("2030-06-10", "10:00", "Asia/Kolkata")!;
  assert.equal(d.toISOString(), "2030-06-10T04:30:00.000Z");
  assert.equal(localTimeString(d, "Asia/Kolkata"), "10:00");
  assert.equal(localDateString(d, "Asia/Kolkata"), "2030-06-10");
});

test("DST: the same wall-clock time has different UTC offsets in summer and winter", () => {
  assert.equal(localToUtc("2030-07-01", "09:00", "America/New_York")!.toISOString(), "2030-07-01T13:00:00.000Z");
  assert.equal(localToUtc("2030-01-15", "09:00", "America/New_York")!.toISOString(), "2030-01-15T14:00:00.000Z");
});

test("DST: a time skipped by spring-forward doesn't exist; the repeated hour resolves to the earlier instant", () => {
  assert.equal(localToUtc("2030-03-10", "02:30", "America/New_York"), null);
  assert.equal(localToUtc("2030-11-03", "01:30", "America/New_York")!.toISOString(), "2030-11-03T05:30:00.000Z");
});

test("invalid inputs are rejected, not rolled over", () => {
  assert.equal(localToUtc("2030-02-31", "10:00", "UTC"), null);
  assert.equal(localToUtc("2030-13-01", "10:00", "UTC"), null);
  assert.equal(localToUtc("tomorrow", "10:00", "UTC"), null);
  assert.equal(localToUtc("2030-01-01", "25:00", "UTC"), null);
  assert.equal(isValidTimeZone("Mars/Base"), false);
});

test("calendar helpers", () => {
  assert.equal(addDays("2030-02-27", 3), "2030-03-02");
  assert.equal(addDays("2030-12-31", 1), "2031-01-01");
  assert.equal(weekdayOf("2030-06-10"), 1); // Monday
  assert.equal(utcToLocalParts(new Date("2030-06-10T18:45:00Z"), "Asia/Kolkata").hour, 0); // midnight local
});

const base = (over: Partial<SlotInput> = {}): SlotInput => ({
  timezone: "Asia/Kolkata",
  hours: [{ weekday: 1, opensAt: "09:00", closesAt: "12:00" }], // Mondays 09–12
  closures: [],
  resourceIds: ["r1"],
  busy: [],
  durationMin: 30,
  stepMin: 30,
  earliest: new Date("2030-01-01T00:00:00Z"),
  fromDate: "2030-06-10", // a Monday
  days: 1,
  ...over,
});

test("slots fill the opening hours and the last one ends at closing time", () => {
  const s = computeSlots(base());
  assert.deepEqual(s.map((x) => x.time), ["09:00", "09:30", "10:00", "10:30", "11:00", "11:30"]);
  assert.equal(s.at(-1)!.end.toISOString(), localToUtc("2030-06-10", "12:00", "Asia/Kolkata")!.toISOString());
});

test("a longer service leaves fewer start times", () => {
  assert.deepEqual(computeSlots(base({ durationMin: 90 })).map((x) => x.time), ["09:00", "09:30", "10:00", "10:30"]);
});

test("days without hours, and closure dates, give nothing", () => {
  assert.equal(computeSlots(base({ fromDate: "2030-06-11" })).length, 0); // Tuesday
  assert.equal(computeSlots(base({ closures: [{ startsOn: "2030-06-09", endsOn: "2030-06-12" }] })).length, 0);
});

test("a lunch break (two intervals) is respected", () => {
  const s = computeSlots(base({ hours: [{ weekday: 1, opensAt: "09:00", closesAt: "10:00" }, { weekday: 1, opensAt: "14:00", closesAt: "15:00" }] }));
  assert.deepEqual(s.map((x) => x.time), ["09:00", "09:30", "14:00", "14:30"]);
});

test("existing bookings block overlapping starts, but back-to-back is fine", () => {
  const busy = [{ resourceId: "r1", startsAt: localToUtc("2030-06-10", "10:00", "Asia/Kolkata")!, endsAt: localToUtc("2030-06-10", "10:30", "Asia/Kolkata")! }];
  const times = computeSlots(base({ busy })).map((x) => x.time);
  assert.ok(!times.includes("10:00"));
  assert.ok(times.includes("09:30") && times.includes("10:30"));
  // a 60-minute service starting 09:30 would run into the 10:00 booking
  assert.ok(!computeSlots(base({ busy, durationMin: 60 })).map((x) => x.time).includes("09:30"));
});

test("two resources: a slot stays open while one of them is free", () => {
  const busy = [{ resourceId: "r1", startsAt: localToUtc("2030-06-10", "10:00", "Asia/Kolkata")!, endsAt: localToUtc("2030-06-10", "10:30", "Asia/Kolkata")! }];
  const slot = computeSlots(base({ busy, resourceIds: ["r1", "r2"] })).find((x) => x.time === "10:00")!;
  assert.deepEqual(slot.resourceIds, ["r2"]);
});

test("minimum notice hides slots that are too soon", () => {
  const earliest = localToUtc("2030-06-10", "10:15", "Asia/Kolkata")!;
  assert.deepEqual(computeSlots(base({ earliest })).map((x) => x.time), ["10:30", "11:00", "11:30"]);
});

test("findSlot confirms an exact start time", () => {
  const input = base();
  assert.ok(findSlot(input, localToUtc("2030-06-10", "10:00", "Asia/Kolkata")!));
  assert.equal(findSlot(input, localToUtc("2030-06-10", "10:10", "Asia/Kolkata")!), undefined); // off the grid
  assert.equal(findSlot(input, localToUtc("2030-06-10", "12:00", "Asia/Kolkata")!), undefined); // closing time
});
