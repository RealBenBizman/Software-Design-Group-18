import request from "supertest";
import bcrypt from "bcryptjs";
import app from "../src/app.js";
import db from "../src/data/database.js";
import { store, resetStore } from "../src/data/store.js";
import { resetServices, listServices } from "../src/data/serviceRepository.js";
import { resetEmployees } from "../src/data/employeeRepository.js";
import { createUser } from "../src/data/userRepository.js";
import { loadQueuesFromDatabase } from "../src/data/queueEntryRepository.js";
import { loadIssueReportsFromDatabase } from "../src/data/issueReportRepository.js";
import {
  seedDemoData,
  buildDemoVisits,
  DEMO_STUDENTS,
  DEMO_PASSWORD
} from "../src/data/demoSeed.js";
import { staffSession } from "./helpers/staffSession.js";
import { studentSession } from "./helpers/studentAccount.js";

// A fixed local time keeps every relative timestamp predictable.
const NOW = new Date(2026, 11, 3, 16, 0, 0);

const count = (sql, ...params) => db.prepare(sql).get(...params).total;
const outcomeCounts = () => Object.fromEntries(
  db.prepare("SELECT outcome, COUNT(*) AS total FROM QueueHistory GROUP BY outcome").all()
    .map((row) => [row.outcome, row.total])
);

let admin;

beforeEach(async () => {
  resetStore();
  resetServices();
  resetEmployees();
  // The running server keeps store.services in sync with SQLite.
  store.services = listServices();
  admin = await staffSession("admin");
});

afterEach(() => {
  delete process.env.NODE_ENV;
});

describe("demo students", () => {
  test("creates 5 student accounts with profiles and hashed passwords", async () => {
    const result = await seedDemoData({ now: NOW });
    expect(result).toMatchObject({ studentsCreated: 5, studentsExisting: 0, activity: "created" });

    const rows = db.prepare(`
      SELECT u.email, u.role, u.user_type, u.password_hash, p.first_name, p.last_name
      FROM Users u JOIN Profiles p ON p.user_id = u.id
      WHERE u.email LIKE '%@queuesmart.test' AND u.role = 'student'
      ORDER BY u.id
    `).all();

    expect(rows.map((row) => `${row.first_name} ${row.last_name}`)).toEqual([
      "Maya Johnson", "Daniel Williams", "Sophia Brown", "Ethan Davis", "Olivia Wilson"
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ role: "student", user_type: "student" });
      expect(row.password_hash).not.toBe(DEMO_PASSWORD);
      expect(bcrypt.compareSync(DEMO_PASSWORD, row.password_hash)).toBe(true);
    }
  });

  test.each(DEMO_STUDENTS.map((student) => student.email))(
    "%s can log in as a student",
    async (email) => {
      await seedDemoData({ now: NOW });
      const response = await request(app)
        .post("/api/auth/login")
        .send({ email, password: DEMO_PASSWORD })
        .expect(200);
      expect(response.body.user.role).toBe("student");
    }
  );

  test("an existing account with a demo email is not overwritten", async () => {
    const existing = createUser({
      firstName: "Real", lastName: "Person", email: "maya@queuesmart.test",
      passwordHash: bcrypt.hashSync("SomethingElse123!", 4), role: "student", userType: "student"
    });

    const result = await seedDemoData({ now: NOW });
    expect(result).toMatchObject({ studentsCreated: 4, studentsExisting: 1 });

    const row = db.prepare(`
      SELECT p.first_name, u.password_hash FROM Users u JOIN Profiles p ON p.user_id = u.id WHERE u.id = ?
    `).get(existing.id);
    expect(row.first_name).toBe("Real");
    expect(bcrypt.compareSync("SomethingElse123!", row.password_hash)).toBe(true);
  });

  test("refuses to change anything when a demo email belongs to staff", async () => {
    createUser({
      firstName: "Staff", lastName: "Member", email: "ethan@queuesmart.test",
      passwordHash: "x", role: "admin", userType: "staff"
    });
    await expect(seedDemoData({ now: NOW })).rejects.toThrow("is not a student account");
    expect(count("SELECT COUNT(*) AS total FROM QueueHistory")).toBe(0);
  });

  test("never runs in production", async () => {
    process.env.NODE_ENV = "production";
    await expect(seedDemoData({ now: NOW })).rejects.toThrow("never created in production");
    expect(count("SELECT COUNT(*) AS total FROM Users WHERE email LIKE '%@queuesmart.test'")).toBe(0);
  });
});

describe("demo queue activity", () => {
  test("creates 11 visits for all 5 students with every outcome", async () => {
    const result = await seedDemoData({ now: NOW });
    expect(result).toMatchObject({ visits: 11, issueReports: 2 });

    expect(count("SELECT COUNT(*) AS total FROM QueueHistory")).toBe(11);
    expect(outcomeCounts()).toEqual({ served: 5, left: 2, removed: 1, waiting: 3 });
    expect(count("SELECT COUNT(DISTINCT userID) AS total FROM QueueHistory")).toBe(5);
    // Maya, Sophia, Ethan, Daniel and Olivia each have more than one visit.
    expect(count(`
      SELECT COUNT(*) AS total FROM (SELECT userID FROM QueueHistory GROUP BY userID HAVING COUNT(*) > 1)
    `)).toBe(5);
  });

  test("records are consistent across QueueEntry, QueueHistory and notifications", async () => {
    await seedDemoData({ now: NOW });

    // Each visit has one queue entry with the same status and join time.
    expect(count(`
      SELECT COUNT(*) AS total
      FROM QueueHistory h
      JOIN QueueEntry e ON e.entryID = h.queueEntryID AND e.userID = h.userID
      WHERE e.status = h.outcome AND e.joinTime = h.joinedAt
        AND e.serviceID = CAST(h.serviceID AS TEXT)
    `)).toBe(11);

    // Finished visits end after they start; waiting visits have no end.
    expect(count("SELECT COUNT(*) AS total FROM QueueHistory WHERE outcome != 'waiting' AND endedAt <= joinedAt")).toBe(0);
    expect(count("SELECT COUNT(*) AS total FROM QueueHistory WHERE outcome = 'waiting' AND endedAt IS NOT NULL")).toBe(0);

    // A student is only ever waiting in one queue at a time.
    expect(count(`
      SELECT COUNT(*) AS total FROM (
        SELECT userID FROM QueueEntry WHERE status = 'waiting' GROUP BY userID HAVING COUNT(*) > 1
      )
    `)).toBe(0);

    // Nothing is dated in the future.
    expect(count("SELECT COUNT(*) AS total FROM QueueHistory WHERE joinedAt > ?", NOW.toISOString())).toBe(0);

    // Everyone got a "joined" notification.
    expect(count("SELECT COUNT(*) AS total FROM NotificationHistory WHERE type = 'joined'")).toBe(11);
  });

  test("waiting students are placed in line in arrival order", async () => {
    await seedDemoData({ now: NOW });
    const waiting = db.prepare(`
      SELECT p.first_name AS name, e.serviceID, e.position
      FROM QueueEntry e JOIN Profiles p ON p.user_id = e.userID
      WHERE e.status = 'waiting' ORDER BY e.serviceID, e.position
    `).all();

    expect(waiting).toEqual([
      { name: "Olivia", serviceID: "1", position: 1 },
      { name: "Sophia", serviceID: "1", position: 2 },
      { name: "Daniel", serviceID: "2", position: 1 }
    ]);
  });

  test("waiting students go after people already in line", async () => {
    const { agent } = await studentSession("early@example.com");
    store.queues[1] = [];
    await agent.post("/api/queue/join").send({ serviceID: 1 }).expect(201);

    await seedDemoData({ now: NOW });
    expect(db.prepare(`
      SELECT position FROM QueueEntry WHERE serviceID = '1' AND status = 'waiting' ORDER BY position
    `).all().map((row) => row.position)).toEqual([1, 2, 3]);
  });

  test.each([
    ["the afternoon", NOW],
    ["just after midnight", new Date(2026, 11, 3, 0, 15, 0)]
  ])("today's visits stay on today's date when seeded in %s", (label, now) => {
    const visits = buildDemoVisits(now);
    expect(visits.filter((visit) => visit.joined.toDateString() === now.toDateString())).toHaveLength(5);
    expect(visits.every((visit) => visit.joined <= now && (!visit.ended || visit.ended <= now))).toBe(true);
    expect(visits.every((visit) => !visit.ended || visit.ended > visit.joined)).toBe(true);
  });
});

describe("running the seed again", () => {
  test("does not duplicate students or activity", async () => {
    await seedDemoData({ now: NOW });
    const again = await seedDemoData({ now: NOW });

    expect(again).toMatchObject({ studentsCreated: 0, studentsExisting: 5, activity: "skipped", visits: 0 });
    expect(count("SELECT COUNT(*) AS total FROM Users WHERE email LIKE '%@queuesmart.test'")).toBe(5);
    expect(count("SELECT COUNT(*) AS total FROM QueueHistory")).toBe(11);
    expect(count("SELECT COUNT(*) AS total FROM QueueEntry")).toBe(11);
    expect(count("SELECT COUNT(*) AS total FROM IssueReport")).toBe(2);
  });

  test("refresh rebuilds only the demo students' activity with new dates", async () => {
    const other = createUser({
      firstName: "Real", lastName: "Student", email: "real@example.com",
      passwordHash: "x", role: "student", userType: "student"
    });
    db.prepare(`
      INSERT INTO QueueHistory (userID, queueEntryID, serviceID, outcome, joinedAt, endedAt, updatedAt)
      VALUES (?, 7000, 3, 'served', '2026-11-20T10:00:00.000Z', '2026-11-20T10:30:00.000Z', '2026-11-20T10:30:00.000Z')
    `).run(other.id);

    await seedDemoData({ now: NOW });
    const later = new Date(NOW.getTime() + 2 * 24 * 60 * 60_000);
    const result = await seedDemoData({ refresh: true, now: later });

    expect(result).toMatchObject({ activity: "refreshed", visits: 11 });
    expect(count("SELECT COUNT(*) AS total FROM QueueHistory")).toBe(12);
    expect(count("SELECT COUNT(*) AS total FROM QueueHistory WHERE userID = ?", other.id)).toBe(1);
    expect(count("SELECT COUNT(*) AS total FROM IssueReport")).toBe(2);
    expect(count("SELECT COUNT(*) AS total FROM QueueHistory WHERE joinedAt > ?", later.toISOString())).toBe(0);
    expect(count("SELECT COUNT(*) AS total FROM QueueHistory WHERE joinedAt >= ?",
      new Date(later.getFullYear(), later.getMonth(), later.getDate()).toISOString())).toBe(5);
  });
});

describe("admin reports match the seeded rows", () => {
  beforeEach(async () => {
    await seedDemoData({ now: NOW });
    loadQueuesFromDatabase();
    loadIssueReportsFromDatabase();
  });

  test("statistics agree with QueueHistory", async () => {
    const { summary, byService } = (await admin.get("/api/reports/statistics").expect(200)).body;

    expect(summary).toEqual({
      totalVisits: count("SELECT COUNT(*) AS total FROM QueueHistory"),
      uniqueUsers: count("SELECT COUNT(DISTINCT userID) AS total FROM QueueHistory"),
      served: 5,
      left: 2,
      removed: 1,
      waiting: 3,
      // Served waits: 19, 32, 22, 18 and 25 minutes.
      averageWaitMinutes: 23.2,
      longestWaitMinutes: 32,
      waitSamples: 5
    });
    expect(byService.map((row) => [row.serviceId, row.totalVisits, row.served, row.waiting]))
      .toEqual([[1, 5, 3, 2], [2, 3, 1, 1], [3, 1, 0, 0], [4, 2, 1, 0]]);
  });

  test("user history lists every visit, newest first, with names and emails", async () => {
    const { rows } = (await admin.get("/api/reports/users").expect(200)).body;
    expect(rows).toHaveLength(11);
    expect(rows[0]).toMatchObject({
      userName: "Sophia Brown", email: "sophia@queuesmart.test",
      serviceName: "FAFSA & Application Help", outcome: "waiting", endedAt: null
    });
    expect(rows.filter((row) => row.email === "maya@queuesmart.test").map((row) => row.outcome))
      .toEqual(["served", "served"]);
  });

  test("the daily report shows today's activity in local time", async () => {
    const start = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate()).toISOString();
    const end = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), 23, 59, 59, 999).toISOString();
    const { summary } = (await admin.get(`/api/reports/statistics?from=${start}&to=${end}`).expect(200)).body;

    expect(summary).toMatchObject({ totalVisits: 5, served: 1, left: 1, waiting: 3, averageWaitMinutes: 25 });
  });

  test("service report shows queue status and live counts", async () => {
    const { rows } = (await admin.get("/api/reports/services").expect(200)).body;
    expect(rows.map((row) => [row.serviceName, row.queueStatus, row.waiting, row.served])).toEqual([
      ["FAFSA & Application Help", "open", 2, 3],
      ["Scholarships & Grants", "open", 1, 1],
      ["Loans & Counseling", "open", 0, 0],
      ["Awards & Disbursement", "closed", 0, 1]
    ]);
  });

  test("the admin dashboard shows the real live queue", async () => {
    const dashboard = (await admin.get("/api/dashboard/admin").expect(200)).body;
    expect(dashboard.studentsWaiting).toBe(3);
    expect(dashboard.activity.studentsServed).toBe(5);
  });

  test("CSV export contains the seeded visits", async () => {
    const csv = (await admin.get("/api/reports/users/export").expect(200)).text;
    const lines = csv.replace(/^﻿/, "").trimEnd().split("\r\n");
    expect(lines).toHaveLength(12);
    expect(csv).toContain("Olivia Wilson,olivia@queuesmart.test,1,FAFSA & Application Help");
  });

  test("both issue reports are listed for the admin", async () => {
    const reports = (await admin.get("/api/reports").expect(200)).body;
    expect(reports.map((report) => [report.user, report.status])).toEqual([
      ["Olivia Wilson", "reviewing"],
      ["Daniel Williams", "open"]
    ]);
  });

  test("the employee serves the next waiting student and reports update", async () => {
    const employee = await staffSession("employee", 1);
    const dashboard = (await employee.get("/api/dashboard/employee/me").expect(200)).body;
    expect(dashboard.service.name).toBe("FAFSA & Application Help");
    expect(dashboard.queue.map((entry) => entry.name)).toEqual(["Olivia Wilson", "Sophia Brown"]);

    // The employee is assigned to FAFSA only.
    await employee.post("/api/queues/2/serve-next").expect(403);

    const served = (await employee.post("/api/queues/1/serve-next").expect(200)).body;
    expect(served.servedUser.name).toBe("Olivia Wilson");

    const olivia = db.prepare("SELECT id FROM Users WHERE email = 'olivia@queuesmart.test'").get();
    expect(db.prepare(`
      SELECT outcome, endedAt FROM QueueHistory WHERE userID = ? AND outcome != 'removed'
    `).get(olivia.id)).toMatchObject({ outcome: "served", endedAt: expect.any(String) });

    const { summary } = (await admin.get("/api/reports/statistics")).body;
    expect(summary).toMatchObject({ served: 6, waiting: 2 });

    // After a restart the queue still has Sophia only.
    resetStore();
    loadQueuesFromDatabase();
    expect(store.queues[1].map((entry) => entry.name)).toEqual(["Sophia Brown"]);
  });

  test("a seeded student sees their own queue status and history", async () => {
    const agent = request.agent(app);
    await agent.post("/api/auth/login")
      .send({ email: "daniel@queuesmart.test", password: DEMO_PASSWORD }).expect(200);

    const status = (await agent.get("/api/queue/status/me").expect(200)).body;
    expect(status).toMatchObject({ inQueue: true, status: { serviceName: "Scholarships & Grants", position: 1 } });

    const history = (await agent.get("/api/history").expect(200)).body;
    expect(history.map((item) => item.outcome)).toEqual(["waiting", "served"]);
  });
});
