
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

const databasePath =
    process.env.DB_PATH ||
    path.join(process.cwd(), "data", "queuesmart.db");

// Create the database directory if it doesn't exist.
if (databasePath !== ":memory:") {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
}

// Open the shared SQLite database.
const db = new Database(databasePath);

// Enable foreign key enforcement.
db.pragma("foreign_keys = ON");

// Improve reliability for concurrent reads.
if (databasePath !== ":memory:") {
    db.pragma("journal_mode = WAL");
}

// Create authentication tables if they don't exist.
db.exec(`
    CREATE TABLE IF NOT EXISTS Users (
        id INTEGER PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'student'
            CHECK (role IN ('student', 'employee', 'admin')),
        user_type TEXT NOT NULL DEFAULT 'student'
            CHECK (user_type IN ('student', 'applicant', 'staff')),
        employee_id INTEGER UNIQUE
    );

    CREATE TABLE IF NOT EXISTS Profiles (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL UNIQUE,
        first_name TEXT NOT NULL,
        last_name TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        FOREIGN KEY (user_id)
            REFERENCES Users(id)
            ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS Service(
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    avg_service_min INTEGER NOT NULL DEFAULT 5,
    is_open INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS Queue (
    id INTEGER PRIMARY KEY,
    service_id INTEGER NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'open',
    FOREIGN KEY (service_id) REFERENCES Service(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS QueueEntry (
    id INTEGER PRIMARY KEY,
    queue_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting',
    priorityLevel TEXT NOT NULL DEFAULT 'Standard',
    joined_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (queue_id) REFERENCES Queue(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS NotificationHist (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    queue_id INTEGER,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
    );
`);

export default db;
