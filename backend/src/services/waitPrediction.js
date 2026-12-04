import db from "../data/database.js";
import { store } from "../data/store.js";
import { estimateWait } from "../utils/waitTime.js";

export const HISTORY_WINDOW_DAYS = 30;
export const MIN_SAMPLE_MINUTES = 1;
export const MAX_SAMPLE_MINUTES = 180;
export const PRIOR_WEIGHT = 2;
const MAX_SAMPLES = 50;

const selectServedVisits = db.prepare(`
  SELECT
    h.joinedAt,
    h.endedAt,
    (
      SELECT COUNT(*) FROM QueueHistory a
      WHERE a.serviceID = h.serviceID
        AND a.historyID <> h.historyID
        AND a.joinedAt IS NOT NULL
        AND a.joinedAt < h.joinedAt
        AND (a.endedAt IS NULL OR a.endedAt > h.joinedAt)
    ) AS ahead
  FROM QueueHistory h
  WHERE h.serviceID = ?
    AND h.outcome = 'served'
    AND h.joinedAt IS NOT NULL
    AND h.endedAt IS NOT NULL
    AND h.endedAt >= ?
  ORDER BY h.endedAt DESC
  LIMIT ?
`);

function minutesPerStudent(row) {
  const waited = (Date.parse(row.endedAt) - Date.parse(row.joinedAt)) / 60000;
  return waited / (row.ahead + 1);
}

export function getServiceWaitProfile(serviceId) {
  const service = store.services.find((item) => item.id === serviceId);
  if (!service) {
    return null;
  }

  const since = new Date(Date.now() - HISTORY_WINDOW_DAYS * 86400000).toISOString();
  const samples = selectServedVisits.all(serviceId, since, MAX_SAMPLES)
    .map(minutesPerStudent)
    .filter((minutes) => minutes >= MIN_SAMPLE_MINUTES && minutes <= MAX_SAMPLE_MINUTES);

  const total = samples.reduce((sum, minutes) => sum + minutes, 0);
  const learned = samples.length
    ? (service.expectedDuration * PRIOR_WEIGHT + total) / (PRIOR_WEIGHT + samples.length)
    : service.expectedDuration;

  return {
    serviceId,
    expectedDuration: service.expectedDuration,
    minutesPerStudent: Math.round(learned * 10) / 10,
    recordedAverage: samples.length ? Math.round((total / samples.length) * 10) / 10 : null,
    sampleSize: samples.length,
    source: samples.length ? "history" : "default"
  };
}

export function predictWait(serviceId, position) {
  const profile = getServiceWaitProfile(serviceId);
  if (!profile || !Number.isInteger(position) || position < 1) {
    return null;
  }

  return {
    ...profile,
    position,
    estimatedWaitMinutes: Math.round(estimateWait(position, profile.minutesPerStudent))
  };
}
