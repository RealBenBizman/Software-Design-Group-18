import request from "supertest";
import bcrypt from "bcryptjs";
import app from "../src/app.js";
import db from "../src/data/database.js";
import { store, resetStore } from "../src/data/store.js";
import { resetServices, setServiceOpen } from "../src/data/serviceRepository.js";
import { resetEmployees } from "../src/data/employeeRepository.js";
import { createUser } from "../src/data/userRepository.js";
import { escapeCsvValue, toCsv } from "../src/utils/csv.js";
import { parseReportFilters } from "../src/routes/reportRoutes.js";
import { staffSession } from "./helpers/staffSession.js";
import { studentSession } from "./helpers/studentAccount.js";

const passwordHash = bcrypt.hashSync("StudentTestPassword123!", 4);

const insertHistory = db.prepare(`
  INSERT INTO QueueHistory
    (userID, queueEntryID, serviceID, outcome, joinedAt, endedAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);

function makeStudent(email, firstName, lastName) {
  return createUser({
    firstName,
    lastName,
    email,
    passwordHash,
    role: "student",
    userType: "student"
  });
}

function addVisit(user, entryId, serviceId, outcome, joinedAt, endedAt) {
  insertHistory.run(
    user.id, entryId, serviceId, outcome, joinedAt, endedAt,
    endedAt || joinedAt
  );
}

// Known visits, so every expected number below can be worked out by hand.
//   Alice  service 1  served   11-01 10:00 -> 10:12   12 min wait
//   Alice  service 2  left     11-02 09:00 -> 09:05    5 min in queue
//   Bob    service 1  served   11-03 14:00 -> 14:30   30 min wait
//   Carol  service 3  served   no join time, ended 11-04 (no wait data)
//   Bob    service 1  removed  11-05 08:00 -> 08:03
//   Carol  service 2  waiting  11-05 12:00, not finished
function seedVisits() {
  const alice = makeStudent("alice@example.com", "Alice", "Nguyen");
  const bob = makeStudent("bob@example.com", "Bob", "Okafor");
  const carol = makeStudent("carol@example.com", "Carol", "Diaz");

  addVisit(alice, 9001, 1, "served", "2026-11-01T10:00:00.000Z", "2026-11-01T10:12:00.000Z");
  addVisit(alice, 9002, 2, "left", "2026-11-02T09:00:00.000Z", "2026-11-02T09:05:00.000Z");
  addVisit(bob, 9003, 1, "served", "2026-11-03T14:00:00.000Z", "2026-11-03T14:30:00.000Z");
  addVisit(carol, 9004, 3, "served", null, "2026-11-04T16:00:00.000Z");
  addVisit(bob, 9005, 1, "removed", "2026-11-05T08:00:00.000Z", "2026-11-05T08:03:00.000Z");
  addVisit(carol, 9006, 2, "waiting", "2026-11-05T12:00:00.000Z", null);

  return { alice, bob, carol };
}

// Strip the Excel byte order mark and split into lines.
const csvLines = (text) => text.replace(/^﻿/, "").trimEnd().split("\r\n");

let admin;

beforeEach(async () => {
  resetStore();
  resetServices();
  resetEmployees();
  admin = await staffSession("admin");
});

describe("report access", () => {
  const paths = [
    "/api/reports/users",
    "/api/reports/services",
    "/api/reports/statistics",
    "/api/reports/users/export",
    "/api/reports/services/export",
    "/api/reports/statistics/export"
  ];

  test.each(paths)("%s requires a login", async (path) => {
    await request(app).get(path).expect(401);
  });

  test.each(paths)("%s rejects employees", async (path) => {
    const employee = await staffSession("employee", 1);
    await employee.get(path).expect(403);
  });

  test.each(paths)("%s rejects students", async (path) => {
    const { agent } = await studentSession();
    await agent.get(path).expect(403);
  });

  test.each(paths)("%s is available to admins", async (path) => {
    await admin.get(path).expect(200);
  });
});

describe("empty reports", () => {
  test("user report has no rows", async () => {
    const response = await admin.get("/api/reports/users").expect(200);
    expect(response.body).toEqual({ filters: {}, rows: [] });
  });

  test("statistics are zero and wait time is not invented", async () => {
    const response = await admin.get("/api/reports/statistics").expect(200);
    expect(response.body.summary).toEqual({
      totalVisits: 0,
      uniqueUsers: 0,
      served: 0,
      left: 0,
      removed: 0,
      waiting: 0,
      averageWaitMinutes: null,
      longestWaitMinutes: null,
      waitSamples: 0
    });
    expect(response.body.byService).toEqual([]);
  });

  test("service report still lists every service with no activity", async () => {
    const response = await admin.get("/api/reports/services").expect(200);
    expect(response.body.rows).toHaveLength(4);
    for (const row of response.body.rows) {
      expect(row).toMatchObject({ totalVisits: 0, uniqueUsers: 0, lastActivity: null });
    }
  });

  test("CSV export has only the header row", async () => {
    const response = await admin.get("/api/reports/users/export").expect(200);
    expect(csvLines(response.text)).toEqual([
      "History ID,User Name,User Email,Service ID,Service,Queue Entry ID,Outcome,Joined At (UTC),Ended At (UTC),Minutes In Queue"
    ]);
  });
});

describe("user participation report", () => {
  test("returns every visit with user, service, times and outcome from SQLite", async () => {
    const { alice } = seedVisits();
    const response = await admin.get("/api/reports/users").expect(200);

    expect(response.body.rows).toHaveLength(6);
    // Newest visit first. 9004 has no join time, so it is dated 11-04.
    expect(response.body.rows.map((row) => row.queueEntryId))
      .toEqual([9006, 9005, 9004, 9003, 9002, 9001]);

    expect(response.body.rows.find((row) => row.queueEntryId === 9001)).toEqual({
      historyId: expect.any(Number),
      userId: alice.id,
      userName: "Alice Nguyen",
      email: "alice@example.com",
      serviceId: 1,
      serviceName: "FAFSA & Application Help",
      queueEntryId: 9001,
      outcome: "served",
      joinedAt: "2026-11-01T10:00:00.000Z",
      endedAt: "2026-11-01T10:12:00.000Z",
      minutesInQueue: 12
    });
  });

  test("unfinished visits and visits without a join time have no time in queue", async () => {
    seedVisits();
    const { rows } = (await admin.get("/api/reports/users")).body;
    expect(rows.find((row) => row.queueEntryId === 9006))
      .toMatchObject({ outcome: "waiting", endedAt: null, minutesInQueue: null });
    expect(rows.find((row) => row.queueEntryId === 9004))
      .toMatchObject({ joinedAt: null, minutesInQueue: null });
  });

  test("filters by service", async () => {
    seedVisits();
    const response = await admin.get("/api/reports/users?serviceId=1").expect(200);
    expect(response.body.filters).toEqual({ serviceId: 1 });
    expect(response.body.rows.map((row) => row.queueEntryId)).toEqual([9005, 9003, 9001]);
  });

  test("filters by date range using the join date", async () => {
    seedVisits();
    const response = await admin
      .get("/api/reports/users?from=2026-11-02&to=2026-11-03")
      .expect(200);
    expect(response.body.rows.map((row) => row.queueEntryId)).toEqual([9003, 9002]);
  });

  test("a visit without a join time is dated by its last update", async () => {
    seedVisits();
    const response = await admin
      .get("/api/reports/users?from=2026-11-04&to=2026-11-04")
      .expect(200);
    expect(response.body.rows.map((row) => row.queueEntryId)).toEqual([9004]);
  });

  test("filters by outcome", async () => {
    seedVisits();
    const response = await admin.get("/api/reports/users?outcome=served").expect(200);
    expect(response.body.rows.map((row) => row.outcome)).toEqual(["served", "served", "served"]);
  });

  test("combines service, date and outcome filters", async () => {
    seedVisits();
    const response = await admin
      .get("/api/reports/users?serviceId=1&from=2026-11-02&outcome=served")
      .expect(200);
    expect(response.body.rows.map((row) => row.queueEntryId)).toEqual([9003]);
  });

  test("a filter that matches nothing returns an empty list", async () => {
    seedVisits();
    const response = await admin.get("/api/reports/users?serviceId=4").expect(200);
    expect(response.body.rows).toEqual([]);
  });
});

describe("service activity report", () => {
  test("shows queue status, staff and activity for each service", async () => {
    seedVisits();
    const { rows } = (await admin.get("/api/reports/services").expect(200)).body;

    expect(rows.map((row) => row.serviceId)).toEqual([1, 2, 3, 4]);
    expect(rows[0]).toEqual({
      serviceId: 1,
      serviceName: "FAFSA & Application Help",
      queueStatus: "open",
      expectedDuration: 20,
      priority: "high",
      staffWorking: 1,
      totalVisits: 3,
      uniqueUsers: 2,
      served: 2,
      left: 0,
      removed: 1,
      waiting: 0,
      lastActivity: "2026-11-05T08:03:00.000Z"
    });
    expect(rows[1]).toMatchObject({ totalVisits: 2, uniqueUsers: 2, left: 1, waiting: 1, staffWorking: 1 });
    expect(rows[3]).toMatchObject({ queueStatus: "closed", staffWorking: 0, totalVisits: 0 });
  });

  test("reflects queue open/close changes saved in SQLite", async () => {
    setServiceOpen(4, true);
    const { rows } = (await admin.get("/api/reports/services?serviceId=4")).body;
    expect(rows).toEqual([expect.objectContaining({ serviceId: 4, queueStatus: "open" })]);
  });

  test("date filters narrow activity but keep every service", async () => {
    seedVisits();
    const { rows } = (await admin.get("/api/reports/services?from=2026-11-05")).body;
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ totalVisits: 1, removed: 1, served: 0 });
    expect(rows[1]).toMatchObject({ totalVisits: 1, waiting: 1, left: 0 });
    expect(rows[2]).toMatchObject({ totalVisits: 0 });
  });
});

describe("queue statistics", () => {
  test("calculates totals and average wait from served visits", async () => {
    seedVisits();
    const response = await admin.get("/api/reports/statistics").expect(200);

    expect(response.body.summary).toEqual({
      totalVisits: 6,
      uniqueUsers: 3,
      served: 3,
      left: 1,
      removed: 1,
      waiting: 1,
      // (12 + 30) / 2. Carol's served visit has no join time, so it is
      // counted as served but left out of the wait average.
      averageWaitMinutes: 21,
      longestWaitMinutes: 30,
      waitSamples: 2
    });
  });

  test("groups activity by service", async () => {
    seedVisits();
    const { byService } = (await admin.get("/api/reports/statistics")).body;

    expect(byService.map((row) => row.serviceId)).toEqual([1, 2, 3]);
    expect(byService[0]).toEqual({
      serviceId: 1,
      serviceName: "FAFSA & Application Help",
      totalVisits: 3,
      uniqueUsers: 2,
      served: 2,
      left: 0,
      removed: 1,
      waiting: 0,
      averageWaitMinutes: 21,
      longestWaitMinutes: 30,
      waitSamples: 2
    });
    expect(byService[2]).toMatchObject({ served: 1, averageWaitMinutes: null, waitSamples: 0 });
  });

  test("service and date filters change the statistics", async () => {
    seedVisits();
    const response = await admin
      .get("/api/reports/statistics?serviceId=1&to=2026-11-01")
      .expect(200);
    expect(response.body.summary).toMatchObject({
      totalVisits: 1, served: 1, averageWaitMinutes: 12, waitSamples: 1
    });
    expect(response.body.byService).toHaveLength(1);
  });

  test("rounds wait times to one decimal place", async () => {
    const dana = makeStudent("dana@example.com", "Dana", "Ray");
    addVisit(dana, 9101, 1, "served", "2026-11-06T10:00:00.000Z", "2026-11-06T10:01:20.000Z");
    const { summary } = (await admin.get("/api/reports/statistics")).body;
    expect(summary.averageWaitMinutes).toBe(1.3);
  });

  test("the admin dashboard counts served visits from SQLite", async () => {
    seedVisits();
    const response = await admin.get("/api/dashboard/admin").expect(200);
    expect(response.body.activity.studentsServed).toBe(3);
  });
});

describe("report filter validation", () => {
  test.each([
    ["serviceId=abc", "serviceId must be a positive integer"],
    ["serviceId=0", "serviceId must be a positive integer"],
    ["serviceId=1.5", "serviceId must be a positive integer"],
    ["serviceId=1&serviceId=2", "serviceId must be given once"],
    ["from=11/01/2026", "from must be a date (YYYY-MM-DD) or a UTC timestamp"],
    ["to=2026-02-30", "to must be a date (YYYY-MM-DD) or a UTC timestamp"],
    ["from=2026-11-05&to=2026-11-01", "from must be on or before to"],
    ["outcome=finished", "outcome must be one of: waiting, served, left, removed"]
  ])("rejects %s", async (query, message) => {
    const response = await admin.get(`/api/reports/users?${query}`).expect(400);
    expect(response.body.errors).toContain(message);
  });

  test("export routes validate filters too", async () => {
    await admin.get("/api/reports/statistics/export?serviceId=x").expect(400);
  });

  test("blank filters are ignored", () => {
    expect(parseReportFilters({ serviceId: "", from: "", to: "", outcome: "" }))
      .toEqual({ filters: {}, errors: [] });
  });
});

describe("CSV export", () => {
  test("user history export is a CSV download with headers and data", async () => {
    seedVisits();
    const response = await admin.get("/api/reports/users/export?serviceId=1").expect(200);

    expect(response.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(response.headers["content-disposition"])
      .toBe('attachment; filename="queuesmart-user-history.csv"');

    const lines = csvLines(response.text);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(
      "History ID,User Name,User Email,Service ID,Service,Queue Entry ID,Outcome,Joined At (UTC),Ended At (UTC),Minutes In Queue"
    );
    expect(lines[3]).toMatch(
      /^\d+,Alice Nguyen,alice@example\.com,1,FAFSA & Application Help,9001,served,2026-11-01T10:00:00\.000Z,2026-11-01T10:12:00\.000Z,12$/
    );
  });

  test("service export has its own file name and columns", async () => {
    seedVisits();
    const response = await admin.get("/api/reports/services/export").expect(200);
    expect(response.headers["content-disposition"])
      .toBe('attachment; filename="queuesmart-service-report.csv"');

    const lines = csvLines(response.text);
    expect(lines[0]).toBe(
      "Service ID,Service,Queue Status,Expected Duration (min),Priority,Staff Working,Queue Visits,Unique Users,Still Waiting,Served,Left,Removed,Last Activity (UTC)"
    );
    expect(lines[1]).toBe(
      "1,FAFSA & Application Help,open,20,high,1,3,2,0,2,0,1,2026-11-05T08:03:00.000Z"
    );
    expect(lines).toHaveLength(5);
  });

  test("statistics export lists each service and an all-services total", async () => {
    seedVisits();
    const response = await admin.get("/api/reports/statistics/export").expect(200);
    expect(response.headers["content-disposition"])
      .toBe('attachment; filename="queuesmart-queue-statistics.csv"');

    const lines = csvLines(response.text);
    expect(lines[0]).toBe(
      "Service ID,Service,Queue Visits,Unique Users,Served,Left,Removed,Still Waiting,Average Wait (min),Longest Wait (min),Served Visits With Wait Data"
    );
    expect(lines[1]).toBe("1,FAFSA & Application Help,3,2,2,0,1,0,21,30,2");
    expect(lines.at(-1)).toBe(",All services,6,3,3,1,1,1,21,30,2");
  });

  test("names with commas, quotes and formulas are escaped", async () => {
    const tricky = makeStudent("tricky@example.com", "=SUM(A1)", 'O"Neil, Jr');
    addVisit(tricky, 9201, 1, "left", "2026-11-07T10:00:00.000Z", "2026-11-07T10:02:00.000Z");

    const response = await admin.get("/api/reports/users/export").expect(200);
    expect(csvLines(response.text)[1]).toContain(`,"'=SUM(A1) O""Neil, Jr",tricky@example.com,`);
  });
});

describe("CSV helper", () => {
  test("escapes values only when needed", () => {
    expect(escapeCsvValue(null)).toBe("");
    expect(escapeCsvValue(undefined)).toBe("");
    expect(escapeCsvValue(12.5)).toBe("12.5");
    expect(escapeCsvValue(-3)).toBe("-3");
    expect(escapeCsvValue("plain")).toBe("plain");
    expect(escapeCsvValue("a,b")).toBe('"a,b"');
    expect(escapeCsvValue('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvValue("two\nlines")).toBe('"two\nlines"');
    expect(escapeCsvValue("@user")).toBe("'@user");
    expect(escapeCsvValue("-1+1")).toBe("'-1+1");
  });

  test("builds a header and one line per row", () => {
    const csv = toCsv(
      [{ header: "Name", value: (row) => row.name }, { header: "Count", value: (row) => row.count }],
      [{ name: "A", count: 1 }, { name: "B, C", count: 0 }]
    );
    expect(csv).toBe('Name,Count\r\nA,1\r\n"B, C",0\r\n');
  });
});

describe("live queue activity reaches the reports", () => {
  test("a student who joins and is served appears with a real wait time", async () => {
    store.queues[1] = [];
    const { agent, user } = await studentSession("live@example.com");

    await agent.post("/api/queue/join").send({ serviceID: 1 }).expect(201);

    let rows = (await admin.get("/api/reports/users?outcome=waiting")).body.rows;
    expect(rows).toEqual([expect.objectContaining({ userId: user.id, serviceId: 1, endedAt: null })]);

    await admin.post("/api/queues/1/serve-next").expect(200);

    rows = (await admin.get("/api/reports/users")).body.rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: user.id, outcome: "served", email: "live@example.com" });
    expect(rows[0].minutesInQueue).toBeGreaterThanOrEqual(0);

    const { summary } = (await admin.get("/api/reports/statistics")).body;
    expect(summary).toMatchObject({ totalVisits: 1, served: 1, waitSamples: 1 });
  });

  test("an employee removing a student from their own queue is reported as removed", async () => {
    store.queues[1] = [];
    const { agent, user } = await studentSession("removed@example.com");
    const joined = await agent.post("/api/queue/join").send({ serviceID: 1 }).expect(201);

    const employee = await staffSession("employee", 1);
    await employee.delete(`/api/queues/1/users/${joined.body.queueData.entryID}`).expect(200);

    const { rows } = (await admin.get("/api/reports/users?outcome=removed")).body;
    expect(rows).toEqual([expect.objectContaining({ userId: user.id, outcome: "removed" })]);
  });
});
