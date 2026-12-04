import db from "./database.js";

// Admin reporting queries. Everything here reads the shared SQLite tables:
// QueueHistory (one row per queue visit), Users/Profiles (who), Service and
// Queue (what and whether it is open) and Employee (who is working it).
//
// QueueHistory.serviceID is INTEGER while Service.serviceID is TEXT, so the
// joins compare them as text.

// Minutes between joining and leaving the queue. Only known when both
// timestamps were saved (visits from before the user had an account have none).
const minutesInQueue = `
    CASE
        WHEN h.joinedAt IS NOT NULL AND h.endedAt IS NOT NULL
        THEN (julianday(h.endedAt) - julianday(h.joinedAt)) * 1440
    END
`;

// A served visit's time in queue is its wait time.
const servedWait = `
    CASE
        WHEN h.outcome = 'served'
         AND h.joinedAt IS NOT NULL
         AND h.endedAt IS NOT NULL
        THEN (julianday(h.endedAt) - julianday(h.joinedAt)) * 1440
    END
`;

// Visits are dated by when the user joined. A few older rows have no join
// time, so fall back to when the row was last updated. Times are stored as
// ISO UTC strings, so they compare correctly as text.
const visitTime = "COALESCE(h.joinedAt, h.updatedAt)";

const isDateOnly = (value) => value.length === 10;

const nextDay = (date) => {
    const day = new Date(`${date}T00:00:00.000Z`);
    day.setUTCDate(day.getUTCDate() + 1);
    return day.toISOString().slice(0, 10);
};

const visitTotals = `
    COUNT(h.historyID) AS totalVisits,
    COUNT(DISTINCT h.userID) AS uniqueUsers,
    COALESCE(SUM(h.outcome = 'served'), 0) AS servedCount,
    COALESCE(SUM(h.outcome = 'left'), 0) AS leftCount,
    COALESCE(SUM(h.outcome = 'removed'), 0) AS removedCount,
    COALESCE(SUM(h.outcome = 'waiting'), 0) AS waitingCount
`;

const waitTotals = `
    AVG(${servedWait}) AS averageWait,
    MAX(${servedWait}) AS longestWait,
    COUNT(${servedWait}) AS waitSamples
`;

// Build the WHERE clauses for the filters that were given.
function historyFilters({ serviceId, from, to, outcome } = {}, options = {}) {
    const clauses = [];
    const params = {};

    if (serviceId !== undefined && !options.skipService) {
        clauses.push("h.serviceID = @serviceId");
        params.serviceId = serviceId;
    }

    // A date (YYYY-MM-DD) covers that whole UTC day. A full timestamp is an
    // exact bound, which the Reports page uses to send the admin's local day.
    if (from !== undefined) {
        clauses.push(`${visitTime} >= @from`);
        params.from = from;
    }

    if (to !== undefined) {
        if (isDateOnly(to)) {
            clauses.push(`${visitTime} < @to`);
            params.to = nextDay(to);
        } else {
            clauses.push(`${visitTime} <= @to`);
            params.to = to;
        }
    }

    if (outcome !== undefined && !options.skipOutcome) {
        clauses.push("h.outcome = @outcome");
        params.outcome = outcome;
    }

    return { clauses, params };
}

const roundMinutes = (value) =>
    value === null || value === undefined ? null : Math.round(value * 10) / 10;

function mapTotals(row) {
    return {
        totalVisits: row.totalVisits,
        uniqueUsers: row.uniqueUsers,
        served: row.servedCount,
        left: row.leftCount,
        removed: row.removedCount,
        waiting: row.waitingCount
    };
}

function mapWaits(row) {
    return {
        averageWaitMinutes: roundMinutes(row.averageWait),
        longestWaitMinutes: roundMinutes(row.longestWait),
        waitSamples: row.waitSamples
    };
}

// Report 1: every queue visit with who, where, when and how it ended.
export function getUserParticipationReport(filters = {}) {
    const { clauses, params } = historyFilters(filters);
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";

    return db.prepare(`
        SELECT
            h.historyID,
            h.userID,
            p.first_name,
            p.last_name,
            u.email,
            h.serviceID,
            s.serviceName,
            h.queueEntryID,
            h.outcome,
            h.joinedAt,
            h.endedAt,
            ${minutesInQueue} AS minutesInQueue
        FROM QueueHistory h
        JOIN Users u ON u.id = h.userID
        LEFT JOIN Profiles p ON p.user_id = u.id
        LEFT JOIN Service s ON s.serviceID = CAST(h.serviceID AS TEXT)
        ${where}
        ORDER BY COALESCE(h.joinedAt, h.updatedAt) DESC, h.historyID DESC
    `).all(params).map((row) => ({
        historyId: row.historyID,
        userId: row.userID,
        userName: [row.first_name, row.last_name].filter(Boolean).join(" "),
        email: row.email,
        serviceId: row.serviceID,
        serviceName: row.serviceName,
        queueEntryId: row.queueEntryID,
        outcome: row.outcome,
        joinedAt: row.joinedAt,
        endedAt: row.endedAt,
        minutesInQueue: roundMinutes(row.minutesInQueue)
    }));
}

// Report 2: each service with its queue status, staff and visit activity.
// Date filters only narrow the activity, so quiet services are still listed.
export function getServiceActivityReport(filters = {}) {
    const { clauses, params } = historyFilters(filters, {
        skipService: true,
        skipOutcome: true
    });
    const joinFilter = clauses.length ? `AND ${clauses.join(" AND ")}` : "";

    let serviceWhere = "";
    if (filters.serviceId !== undefined) {
        serviceWhere = "WHERE s.serviceID = @serviceText";
        params.serviceText = String(filters.serviceId);
    }

    return db.prepare(`
        SELECT
            s.serviceID,
            s.serviceName,
            s.expectedDuration,
            s.priority,
            q.status AS queueStatus,
            (
                SELECT COUNT(*)
                FROM Employee e
                WHERE e.service_id = s.serviceID AND e.status = 'working'
            ) AS staffWorking,
            ${visitTotals},
            MAX(h.updatedAt) AS lastActivity
        FROM Service s
        LEFT JOIN Queue q ON q.queueID = 'q-' || s.serviceID
        LEFT JOIN QueueHistory h
            ON CAST(h.serviceID AS TEXT) = s.serviceID
            ${joinFilter}
        ${serviceWhere}
        GROUP BY s.serviceID
        ORDER BY CAST(s.serviceID AS INTEGER)
    `).all(params).map((row) => ({
        serviceId: Number(row.serviceID),
        serviceName: row.serviceName,
        queueStatus: row.queueStatus || "closed",
        expectedDuration: row.expectedDuration,
        priority: row.priority,
        staffWorking: row.staffWorking,
        ...mapTotals(row),
        lastActivity: row.lastActivity
    }));
}

// Report 3: totals and wait times overall and for each service.
export function getQueueStatistics(filters = {}) {
    const { clauses, params } = historyFilters(filters, { skipOutcome: true });
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";

    const summary = db.prepare(`
        SELECT ${visitTotals}, ${waitTotals}
        FROM QueueHistory h
        ${where}
    `).get(params);

    const byService = db.prepare(`
        SELECT
            h.serviceID,
            s.serviceName,
            ${visitTotals},
            ${waitTotals}
        FROM QueueHistory h
        LEFT JOIN Service s ON s.serviceID = CAST(h.serviceID AS TEXT)
        ${where}
        GROUP BY h.serviceID
        ORDER BY h.serviceID
    `).all(params);

    return {
        summary: { ...mapTotals(summary), ...mapWaits(summary) },
        byService: byService.map((row) => ({
            serviceId: row.serviceID,
            serviceName: row.serviceName,
            ...mapTotals(row),
            ...mapWaits(row)
        }))
    };
}

// Total served visits, used by the admin dashboard.
export function countServedVisits() {
    return db.prepare(`
        SELECT COUNT(*) AS count FROM QueueHistory WHERE outcome = 'served'
    `).get().count;
}
