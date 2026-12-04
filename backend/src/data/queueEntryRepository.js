import db from "./database.js";
import { store } from "./store.js";

// Live queue entries are kept in store.queues because every queue route
// (student join/leave, staff serve/remove/reorder) works on that array.
// This file writes each change through to the shared QueueEntry table and
// rebuilds store.queues from it when the backend starts, so the queue
// survives a restart.
//
// QueueEntry rows keep their final status (served/left/removed) after the
// visit ends; QueueHistory still holds the full visit record for reports.

// Databases created before `position` existed get the column added here.
const hasPosition = db.prepare("PRAGMA table_info(QueueEntry)").all()
    .some((column) => column.name === "position");

if (!hasPosition) {
    db.exec("ALTER TABLE QueueEntry ADD COLUMN position INTEGER");
}

export const ACTIVE_QUEUE_STATUSES = ["waiting", "almost ready"];

const selectUser = db.prepare("SELECT id FROM Users WHERE id = ?");
const selectQueue = db.prepare("SELECT queueID FROM Queue WHERE queueID = ?");

const upsertEntry = db.prepare(`
    INSERT INTO QueueEntry
        (entryID, queueID, userID, serviceID, priority, joinTime, status, position)
    VALUES (@id, @queueId, @userId, @serviceId, @priority, @joinTime, @status, NULL)
    ON CONFLICT(entryID) DO UPDATE SET
        queueID = excluded.queueID,
        userID = excluded.userID,
        serviceID = excluded.serviceID,
        priority = excluded.priority,
        joinTime = excluded.joinTime,
        status = excluded.status,
        position = NULL
`);

const setPosition = db.prepare(`
    UPDATE QueueEntry
    SET position = ?
    WHERE entryID = ? AND status IN ('waiting', 'almost ready')
`);

const setStatus = db.prepare(`
    UPDATE QueueEntry SET status = ? WHERE entryID = ?
`);

const finishEntry = db.prepare(`
    UPDATE QueueEntry SET status = ?, position = NULL WHERE entryID = ?
`);

const selectActive = db.prepare(`
    SELECT
        qe.entryID,
        qe.userID,
        qe.serviceID,
        qe.priority,
        qe.joinTime,
        qe.status,
        p.first_name,
        p.last_name,
        u.email
    FROM QueueEntry qe
    JOIN Users u ON u.id = qe.userID
    LEFT JOIN Profiles p ON p.user_id = qe.userID
    WHERE qe.status IN ('waiting', 'almost ready')
    ORDER BY CAST(qe.serviceID AS INTEGER), qe.position IS NULL, qe.position, qe.joinTime, qe.entryID
`);

const selectHighestEntryId = db.prepare(`
    SELECT MAX(
        (SELECT COALESCE(MAX(entryID), 0) FROM QueueEntry),
        (SELECT COALESCE(MAX(queueEntryID), 0) FROM QueueHistory)
    ) AS highest
`);

const toIso = (value) =>
    typeof value === "string" && Number.isFinite(Date.parse(value))
        ? new Date(value).toISOString()
        : new Date().toISOString();

// Save each waiting student's place in line (1 = next to be served).
export function syncQueuePositions(serviceId) {
    const queue = store.queues[serviceId] || [];
    db.transaction(() => {
        queue.forEach((entry, index) => setPosition.run(index + 1, entry.id));
    })();
}

// Called when a student joins. Entries for users without an account (the
// old in-memory sample queue) or for a service missing from SQLite are not
// saved, so persistence never blocks a join.
export function saveQueueEntry(serviceId, entry) {
    if (!selectUser.get(entry.userId) || !selectQueue.get(`q-${serviceId}`)) {
        return false;
    }

    upsertEntry.run({
        id: entry.id,
        queueId: `q-${serviceId}`,
        userId: entry.userId,
        serviceId: String(serviceId),
        priority: entry.priority || "normal",
        joinTime: toIso(entry.joinedAt || entry.joined),
        status: entry.status || "waiting"
    });
    syncQueuePositions(serviceId);
    return true;
}

// waiting <-> almost ready
export function updateQueueEntryStatus(entryId, status) {
    setStatus.run(status, entryId);
}

// served, left or removed: the entry leaves the line.
export function finishQueueEntry(serviceId, entry, outcome) {
    finishEntry.run(outcome, entry.id);
    syncQueuePositions(serviceId);
}

// Rebuild store.queues from SQLite. Called once when the server starts.
// The sample queue in store.js uses made-up users, so it is replaced.
export function loadQueuesFromDatabase() {
    const queues = {};
    for (const service of store.services) {
        queues[service.id] = [];
    }

    for (const row of selectActive.all()) {
        const serviceId = Number(row.serviceID);
        const name = [row.first_name, row.last_name].filter(Boolean).join(" ");
        (queues[serviceId] ??= []).push({
            id: row.entryID,
            userId: row.userID,
            name: name || row.email,
            joined: row.joinTime,
            joinedAt: row.joinTime,
            status: row.status,
            priority: row.priority || "normal"
        });
    }

    store.queues = queues;

    // New entries must not reuse an id that already has a queue or history row.
    const { highest } = selectHighestEntryId.get();
    store.nextQueueEntryId = Math.max(store.nextQueueEntryId, highest + 1);

    return queues;
}
