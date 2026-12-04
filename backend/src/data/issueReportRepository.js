import db from "./database.js";
import { store } from "./store.js";

// Student issue reports ("Report an Issue" page) are kept in store.reports by
// the account and report routes. Each change is written through to this
// table and store.reports is rebuilt from it when the backend starts.
db.exec(`
    CREATE TABLE IF NOT EXISTS IssueReport (
        id INTEGER PRIMARY KEY,
        userID INTEGER NOT NULL,
        userName TEXT NOT NULL,
        reportDate TEXT NOT NULL,
        category TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open'
            CHECK (status IN ('open', 'reviewing', 'resolved')),
        createdAt TEXT NOT NULL,
        FOREIGN KEY (userID)
            REFERENCES Users(id)
            ON DELETE CASCADE
    );
`);

const selectUser = db.prepare("SELECT id FROM Users WHERE id = ?");

const upsertReport = db.prepare(`
    INSERT INTO IssueReport
        (id, userID, userName, reportDate, category, subject, description, status, createdAt)
    VALUES (@id, @userId, @user, @date, @category, @subject, @description, @status, @createdAt)
    ON CONFLICT(id) DO UPDATE SET
        userID = excluded.userID,
        userName = excluded.userName,
        reportDate = excluded.reportDate,
        category = excluded.category,
        subject = excluded.subject,
        description = excluded.description,
        status = excluded.status
`);

const setStatus = db.prepare("UPDATE IssueReport SET status = ? WHERE id = ?");

const selectAll = db.prepare(`
    SELECT * FROM IssueReport ORDER BY reportDate, id
`);

export function saveIssueReport(report) {
    // The sample reports in store.js belong to made-up users and are not saved.
    if (!selectUser.get(report.userId)) {
        return false;
    }

    upsertReport.run({
        id: report.id,
        userId: report.userId,
        user: report.user,
        date: report.date,
        category: report.category,
        subject: report.subject ?? "",
        description: report.description,
        status: report.status,
        createdAt: new Date().toISOString()
    });
    return true;
}

export function updateIssueReportStatus(id, status) {
    setStatus.run(status, id);
}

// Rebuild store.reports from SQLite. Called once when the server starts.
export function loadIssueReportsFromDatabase() {
    store.reports = selectAll.all().map((row) => ({
        id: row.id,
        userId: row.userID,
        user: row.userName,
        date: row.reportDate,
        category: row.category,
        subject: row.subject,
        description: row.description,
        status: row.status
    }));
    return store.reports;
}
