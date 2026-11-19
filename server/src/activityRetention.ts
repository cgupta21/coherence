import { db } from "./db";

const DAY_MS = 24 * 60 * 60 * 1000;
const INDIA_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export function timelineDayStart(timestamp: number) {
  return Math.floor((timestamp + INDIA_OFFSET_MS) / DAY_MS) * DAY_MS - INDIA_OFFSET_MS;
}

/** Calendar-day retention, applied per document when its timeline is opened/refreshed. */
export async function retainActivityDay(docId: string, dayStart: number) {
  await db.run(`DELETE FROM activity WHERE doc_id = $1 AND created_at < $2 AND id NOT IN (
    SELECT id FROM activity WHERE doc_id = $1 AND created_at < $2 ORDER BY created_at DESC, id DESC LIMIT 3
  )`, [docId, dayStart]);
}
