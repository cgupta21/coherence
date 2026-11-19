import assert from "node:assert/strict";
import { dailyTimeline, timelineDayStart } from "../src/lib/time";

const day = Date.UTC(2026, 10, 19, 18, 30); // Midnight Nov 20 in India.
assert.equal(timelineDayStart(day), day);
assert.equal(timelineDayStart(day - 1), day - 86_400_000);
const today = Array.from({ length: 65 }, (_, i) => ({ id: 100 + i, at: day + 1000 + i }));
const yesterday = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, at: day - 1000 - i }));
const older = [{ id: 90, at: day - 7 * 86_400_000 }];
const source = [...older, ...yesterday, ...today];
const first = dailyTimeline(source, day);
assert.equal(first.length, 68, "today is not capped, and only three older entries survive");
assert.deepEqual(first.filter((entry) => entry.at < day).map((entry) => entry.id), [1, 2, 3]);
assert.equal(source.length, 78, "the renderer must not mutate its input");
const tomorrow = dailyTimeline(first, day + 86_400_000);
assert.deepEqual(tomorrow.map((entry) => entry.id), [164, 163, 162], "yesterday's long timeline becomes its latest three entries at midnight");
const newDay = { id: 200, at: day + 86_400_000 + 1 };
assert.deepEqual(dailyTimeline([...first, newDay], day + 86_400_000).map((entry) => entry.id), [200, 164, 163, 162]);
assert.equal(dailyTimeline(yesterday.slice(0, 2), day).length, 2, "short history is preserved");
assert.equal(dailyTimeline(dailyTimeline(source, day), day).length, first.length);
console.log("Indian calendar midnight, all current-day activity and three previous entries: ALL PASSED");
