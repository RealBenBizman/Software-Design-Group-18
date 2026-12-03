import db from "../src/data/database.js";
import { store, resetStore } from "../src/data/store.js";
import { resetServices } from "../src/data/serviceRepository.js";
import { resetEmployees } from "../src/data/employeeRepository.js";
import { loadQueuesFromDatabase } from "../src/data/queueEntryRepository.js";
import { loadIssueReportsFromDatabase } from "../src/data/issueReportRepository.js";
import { staffSession } from "./helpers/staffSession.js";
import { studentSession } from "./helpers/studentAccount.js";

const entryRow = db.prepare("SELECT * FROM QueueEntry WHERE entryID = ?");
const activeRows = db.prepare(`
  SELECT entryID, userID, status, position FROM QueueEntry
  WHERE serviceID = ? AND status IN ('waiting', 'almost ready')
  ORDER BY position
`);

let admin;

beforeEach(async () => {
  resetStore();
  resetServices();
  resetEmployees();
  store.queues[1] = [];
  admin = await staffSession("admin");
});

async function joinAs(email, serviceID = 1) {
  const { agent, user } = await studentSession(email);
  const response = await agent.post("/api/queue/join").send({ serviceID }).expect(201);
  return { agent, user, entryId: response.body.queueData.entryID };
}

describe("live queue entries are saved in SQLite", () => {
  test("joining saves the entry with its place in line", async () => {
    const first = await joinAs("first@example.com");
    const second = await joinAs("second@example.com");

    expect(entryRow.get(first.entryId)).toMatchObject({
      queueID: "q-1", userID: first.user.id, serviceID: "1", status: "waiting", position: 1
    });
    expect(activeRows.all("1").map((row) => row.userID)).toEqual([first.user.id, second.user.id]);
    expect(activeRows.all("1").map((row) => row.position)).toEqual([1, 2]);
  });

  test("serving keeps the row with its final status and moves everyone up", async () => {
    const first = await joinAs("first@example.com");
    const second = await joinAs("second@example.com");

    await admin.post("/api/queues/1/serve-next").expect(200);

    expect(entryRow.get(first.entryId)).toMatchObject({ status: "served", position: null });
    expect(entryRow.get(second.entryId)).toMatchObject({ status: "waiting", position: 1 });
  });

  test("leaving and being removed are saved", async () => {
    const leaver = await joinAs("leaver@example.com");
    const removed = await joinAs("removed@example.com");

    await leaver.agent.post("/api/queue/leave").send({ serviceID: 1 }).expect(200);
    await admin.delete(`/api/queues/1/users/${removed.entryId}`).expect(200);

    expect(entryRow.get(leaver.entryId).status).toBe("left");
    expect(entryRow.get(removed.entryId).status).toBe("removed");
    expect(activeRows.all("1")).toEqual([]);
  });

  test("reordering and almost-ready status are saved", async () => {
    const first = await joinAs("first@example.com");
    const second = await joinAs("second@example.com");

    await admin.patch("/api/queues/1/reorder").send({ fromIndex: 1, toIndex: 0 }).expect(200);
    await admin.patch(`/api/queues/1/users/${first.entryId}/status`)
      .send({ status: "almost ready" }).expect(200);

    expect(activeRows.all("1")).toEqual([
      { entryID: second.entryId, userID: second.user.id, status: "waiting", position: 1 },
      { entryID: first.entryId, userID: first.user.id, status: "almost ready", position: 2 }
    ]);
  });

  test("the sample queue with made-up users is never saved", async () => {
    resetStore();
    await admin.post("/api/queues/1/serve-next").expect(200);
    expect(db.prepare("SELECT COUNT(*) AS total FROM QueueEntry").get().total).toBe(0);
  });
});

describe("restarting the backend restores the queue", () => {
  test("loadQueuesFromDatabase rebuilds every queue in order with names", async () => {
    const first = await joinAs("first@example.com");
    const second = await joinAs("second@example.com");
    const other = await joinAs("other@example.com", 2);
    await admin.patch("/api/queues/1/reorder").send({ fromIndex: 1, toIndex: 0 }).expect(200);

    // Simulate a restart: the in-memory queue starts as the sample data again.
    resetStore();
    loadQueuesFromDatabase();

    expect(store.queues[1].map((entry) => entry.id)).toEqual([second.entryId, first.entryId]);
    expect(store.queues[1][0]).toMatchObject({ userId: second.user.id, name: "Test Student", status: "waiting" });
    expect(store.queues[2].map((entry) => entry.id)).toEqual([other.entryId]);
    expect(store.queues[3]).toEqual([]);
  });

  test("new entries after a restart never reuse an old entry id", async () => {
    const first = await joinAs("first@example.com");
    await admin.post("/api/queues/1/serve-next").expect(200);

    resetStore();
    loadQueuesFromDatabase();
    expect(store.nextQueueEntryId).toBe(first.entryId + 1);

    // A visit that is only in QueueHistory also counts.
    db.prepare(`
      INSERT INTO QueueHistory (userID, queueEntryID, serviceID, outcome, joinedAt, endedAt, updatedAt)
      VALUES (?, 9000, 2, 'served', '2026-11-01T10:00:00.000Z', '2026-11-01T10:10:00.000Z', '2026-11-01T10:10:00.000Z')
    `).run(first.user.id);
    loadQueuesFromDatabase();
    expect(store.nextQueueEntryId).toBe(9001);
  });

  test("a restored student can be served and it is recorded in history", async () => {
    const waiting = await joinAs("waiting@example.com");
    resetStore();
    loadQueuesFromDatabase();

    const employee = await staffSession("employee", 1);
    const served = await employee.post("/api/queues/1/serve-next").expect(200);

    expect(served.body.servedUser.id).toBe(waiting.entryId);
    const { rows } = (await admin.get("/api/reports/users")).body;
    expect(rows).toEqual([expect.objectContaining({ queueEntryId: waiting.entryId, outcome: "served" })]);
  });
});

describe("issue reports are saved in SQLite", () => {
  const reportRow = db.prepare("SELECT * FROM IssueReport WHERE id = ?");

  test("a submitted report and its status change survive a restart", async () => {
    const { agent, user } = await studentSession("reporter@example.com");
    const created = await agent.post("/api/account/reports").send({
      issueType: "system", subject: "Status page", description: "It did not refresh."
    }).expect(201);

    expect(reportRow.get(created.body.id)).toMatchObject({
      userID: user.id, userName: "Test Student", category: "System Issue",
      subject: "Status page", status: "open"
    });

    await admin.patch(`/api/reports/${created.body.id}/status`).send({ status: "reviewing" }).expect(200);
    expect(reportRow.get(created.body.id).status).toBe("reviewing");

    resetStore();
    loadIssueReportsFromDatabase();
    const reports = (await admin.get("/api/reports").expect(200)).body;
    expect(reports).toEqual([expect.objectContaining({
      id: created.body.id, subject: "Status page", status: "reviewing", userId: user.id
    })]);
  });

  test("sample reports from made-up users are not saved", async () => {
    await admin.patch("/api/reports/1001/status").send({ status: "resolved" }).expect(200);
    expect(db.prepare("SELECT COUNT(*) AS total FROM IssueReport").get().total).toBe(0);
  });
});
