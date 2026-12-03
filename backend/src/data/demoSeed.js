import bcrypt from "bcryptjs";
import db from "./database.js";
import "./serviceRepository.js";
import "./employeeRepository.js";
import "./queueEntryRepository.js";
import "./issueReportRepository.js";
import { createUser, findUserByEmail } from "./userRepository.js";

// Development-only demo data: 5 student logins plus their queue visits and
// two issue reports. Run with `npm run seed:demo` (see README). It only ever
// creates or changes records that belong to these 5 demo students.

export const DEMO_PASSWORD = "StudentTest123!";

export const DEMO_STUDENTS = [
    { key: "maya", firstName: "Maya", lastName: "Johnson", email: "maya@queuesmart.test", phone: "713-555-0141" },
    { key: "daniel", firstName: "Daniel", lastName: "Williams", email: "daniel@queuesmart.test", phone: "713-555-0142" },
    { key: "sophia", firstName: "Sophia", lastName: "Brown", email: "sophia@queuesmart.test", phone: "713-555-0143" },
    { key: "ethan", firstName: "Ethan", lastName: "Davis", email: "ethan@queuesmart.test", phone: "713-555-0144" },
    { key: "olivia", firstName: "Olivia", lastName: "Wilson", email: "olivia@queuesmart.test", phone: "713-555-0145" }
];

// A local wall-clock time some days ago.
function daysAgoAt(now, days, hour, minute) {
    const date = new Date(now);
    date.setDate(date.getDate() - days);
    date.setHours(hour, minute, 0, 0);
    return date;
}

const minutesAgo = (now, minutes) => new Date(now.getTime() - minutes * 60_000);
const minutesAfter = (date, minutes) => new Date(date.getTime() + minutes * 60_000);

// Today's visits span the last 150 minutes. Just after midnight that would
// reach into yesterday, so they are squeezed into the time since midnight.
const TODAY_SPAN_MINUTES = 150;

// Every visit, in the order it happened. Waiting visits have no end time.
export function buildDemoVisits(now = new Date()) {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    const sinceMidnight = (now - midnight) / 60_000;
    const scale = Math.min(1, Math.max(0, sinceMidnight - 1) / TODAY_SPAN_MINUTES);

    const visit = (student, serviceId, outcome, joined, waitMinutes) => ({
        student,
        serviceId,
        outcome,
        joined,
        ended: outcome === "waiting" ? null : minutesAfter(joined, waitMinutes)
    });

    // A visit earlier today: joined `ago` minutes before now.
    const todayVisit = (student, serviceId, outcome, ago, waitMinutes = 0) =>
        visit(student, serviceId, outcome, minutesAgo(now, ago * scale), waitMinutes * scale);

    return [
        visit("maya", 2, "served", daysAgoAt(now, 6, 10, 5), 19),
        visit("ethan", 1, "served", daysAgoAt(now, 5, 14, 10), 32),
        visit("sophia", 3, "left", daysAgoAt(now, 4, 11, 0), 15),
        visit("daniel", 1, "served", daysAgoAt(now, 3, 9, 30), 22),
        visit("olivia", 4, "removed", daysAgoAt(now, 2, 13, 20), 6),
        visit("ethan", 4, "served", daysAgoAt(now, 1, 15, 0), 18),
        todayVisit("maya", 1, "served", 150, 25),
        todayVisit("sophia", 2, "left", 95, 13),
        todayVisit("olivia", 1, "waiting", 45),
        todayVisit("daniel", 2, "waiting", 30),
        todayVisit("sophia", 1, "waiting", 12)
    ];
}

// Same date format the Report an Issue route uses.
const officeDate = (date) =>
    date.toLocaleDateString("en-CA", { timeZone: "America/Chicago" });

export function buildDemoIssueReports(now = new Date()) {
    return [
        {
            student: "daniel",
            date: officeDate(now),
            category: "System Issue",
            subject: "Queue position did not update",
            description: "My queue status page kept showing the same position after a student ahead of me was served. Refreshing the page fixed it.",
            status: "open"
        },
        {
            student: "olivia",
            date: officeDate(daysAgoAt(now, 2, 14, 0)),
            category: "System Issue",
            subject: "No notification before I was removed",
            description: "I was waiting in the Awards & Disbursement queue and was removed without getting the 'turn is approaching' notification first.",
            status: "reviewing"
        }
    ];
}

const statements = {
    serviceName: db.prepare("SELECT serviceName FROM Service WHERE serviceID = ?"),
    highestEntryId: db.prepare(`
        SELECT MAX(
            (SELECT COALESCE(MAX(entryID), 0) FROM QueueEntry),
            (SELECT COALESCE(MAX(queueEntryID), 0) FROM QueueHistory),
            401
        ) AS highest
    `),
    lastPosition: db.prepare(`
        SELECT COALESCE(MAX(position), 0) AS last
        FROM QueueEntry
        WHERE serviceID = ? AND status IN ('waiting', 'almost ready')
    `),
    highestReportId: db.prepare("SELECT MAX(COALESCE(MAX(id), 0), 1002) AS highest FROM IssueReport"),
    activityCount: db.prepare(`
        SELECT
            (SELECT COUNT(*) FROM QueueHistory WHERE userID = @id) +
            (SELECT COUNT(*) FROM QueueEntry WHERE userID = @id) +
            (SELECT COUNT(*) FROM IssueReport WHERE userID = @id) AS total
    `),
    insertEntry: db.prepare(`
        INSERT INTO QueueEntry
            (entryID, queueID, userID, serviceID, priority, joinTime, status, position)
        VALUES (?, ?, ?, ?, 'normal', ?, ?, ?)
    `),
    insertHistory: db.prepare(`
        INSERT INTO QueueHistory
            (userID, queueEntryID, serviceID, outcome, joinedAt, endedAt, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    insertNotification: db.prepare(`
        INSERT OR IGNORE INTO NotificationHistory
            (userID, queueEntryID, serviceID, type, message, timeStamp, status)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    insertReport: db.prepare(`
        INSERT INTO IssueReport
            (id, userID, userName, reportDate, category, subject, description, status, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    deleteActivity: [
        db.prepare("DELETE FROM NotificationHistory WHERE userID = ?"),
        db.prepare("DELETE FROM QueueHistory WHERE userID = ?"),
        db.prepare("DELETE FROM QueueEntry WHERE userID = ?"),
        db.prepare("DELETE FROM IssueReport WHERE userID = ?")
    ]
};

// Create the 5 student logins. Existing accounts are left exactly as they are.
async function ensureStudents() {
    const users = {};
    let created = 0;
    let passwordHash = null;

    for (const student of DEMO_STUDENTS) {
        let user = findUserByEmail(student.email);

        if (!user) {
            passwordHash ??= await bcrypt.hash(DEMO_PASSWORD, 10);
            user = createUser({ ...student, passwordHash, role: "student", userType: "student" });
            created += 1;
        }

        users[student.key] = user;
    }

    return { users, created };
}

function insertActivity(users, now) {
    let nextEntryId = statements.highestEntryId.get().highest + 1;
    const positions = {};
    const visits = buildDemoVisits(now);

    for (const visit of visits) {
        const user = users[visit.student];
        const serviceId = visit.serviceId;
        const serviceName = statements.serviceName.get(String(serviceId))?.serviceName;
        if (!serviceName) {
            throw new Error(`service ${serviceId} does not exist; start the backend once first`);
        }

        const entryId = nextEntryId++;
        const joinedAt = visit.joined.toISOString();
        const endedAt = visit.ended?.toISOString() ?? null;
        const waiting = visit.outcome === "waiting";

        let position = null;
        if (waiting) {
            positions[serviceId] ??= statements.lastPosition.get(String(serviceId)).last;
            position = ++positions[serviceId];
        }

        statements.insertEntry.run(
            entryId, `q-${serviceId}`, user.id, String(serviceId), joinedAt, visit.outcome, position
        );
        statements.insertHistory.run(
            user.id, entryId, serviceId, visit.outcome, joinedAt, endedAt, endedAt ?? joinedAt
        );

        // The same notifications the app sends: one on joining, and an
        // "almost ready" one for the next two in line.
        statements.insertNotification.run(
            user.id, entryId, serviceId, "joined",
            `You joined the queue for ${serviceName}.`,
            joinedAt, waiting ? "sent" : "viewed"
        );

        const almostReadyAt = visit.outcome === "served"
            ? new Date(Math.max(visit.joined.getTime(), visit.ended.getTime() - 5 * 60_000))
            : waiting && position <= 2 ? minutesAfter(visit.joined, 1) : null;

        if (almostReadyAt) {
            statements.insertNotification.run(
                user.id, entryId, serviceId, "almost-ready",
                `Your turn for ${serviceName} is approaching. Please be ready.`,
                almostReadyAt.toISOString(), waiting ? "sent" : "viewed"
            );
        }
    }

    let nextReportId = statements.highestReportId.get().highest + 1;
    const reports = buildDemoIssueReports(now);
    for (const report of reports) {
        const user = users[report.student];
        statements.insertReport.run(
            nextReportId++, user.id, `${user.firstName} ${user.lastName}`, report.date,
            report.category, report.subject, report.description, report.status, now.toISOString()
        );
    }

    return { visits: visits.length, issueReports: reports.length };
}

/**
 * Create the demo students and (once) their activity.
 * refresh: remove only the demo students' existing activity and rebuild it
 * with dates relative to now (accounts are kept).
 */
export async function seedDemoData({ refresh = false, now = new Date() } = {}) {
    if (process.env.NODE_ENV === "production") {
        throw new Error("Demo data is for development only and is never created in production.");
    }

    const { users, created } = await ensureStudents();
    const demoUsers = Object.values(users);

    const nonStudent = demoUsers.find((user) => user.role !== "student");
    if (nonStudent) {
        throw new Error(`${nonStudent.email} exists but is not a student account; demo data was not changed.`);
    }

    const result = db.transaction(() => {
        if (refresh) {
            for (const user of demoUsers) {
                for (const statement of statements.deleteActivity) statement.run(user.id);
            }
        } else if (demoUsers.some((user) => statements.activityCount.get({ id: user.id }).total > 0)) {
            return { activity: "skipped", visits: 0, issueReports: 0 };
        }

        return { activity: refresh ? "refreshed" : "created", ...insertActivity(users, now) };
    })();

    return { studentsCreated: created, studentsExisting: demoUsers.length - created, ...result };
}
