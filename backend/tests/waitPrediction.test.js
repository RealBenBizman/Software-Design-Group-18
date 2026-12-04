import db from "../src/data/database.js";
import { store, resetStore } from "../src/data/store.js";
import { recordQueueHistory } from "../src/services/historyService.js";
import {
  getServiceWaitProfile,
  predictWait,
  HISTORY_WINDOW_DAYS,
  PRIOR_WEIGHT
} from "../src/services/waitPrediction.js";
import { createStudent, studentSession } from "./helpers/studentAccount.js";
import { staffSession } from "./helpers/staffSession.js";

const minute = 60 * 1000;
const setTimes = db.prepare("UPDATE QueueHistory SET joinedAt = ?, endedAt = ? WHERE queueEntryID = ?");

let student;
let nextEntryId;

function visit(serviceId, outcome, joinedMinutesAgo, waitedMinutes, userId = student.id) {
  const id = nextEntryId++;
  const joinedAt = new Date(Date.now() - joinedMinutesAgo * minute);
  recordQueueHistory(serviceId, { id, userId, joinedAt: joinedAt.toISOString() }, outcome);
  const endedAt = outcome === "waiting" ? null : new Date(joinedAt.getTime() + waitedMinutes * minute).toISOString();
  setTimes.run(joinedAt.toISOString(), endedAt, id);
  return id;
}

beforeEach(() => {
  resetStore();
  student = createStudent("prediction@example.com");
  nextEntryId = 5001;
});

describe("wait prediction from queue history", () => {
  test("uses the service's expected duration when there is no history", () => {
    expect(getServiceWaitProfile(1)).toEqual({
      serviceId: 1,
      expectedDuration: 20,
      minutesPerStudent: 20,
      recordedAverage: null,
      sampleSize: 0,
      source: "default"
    });
    expect(predictWait(1, 4).estimatedWaitMinutes).toBe(60);
    expect(predictWait(1, 1).estimatedWaitMinutes).toBe(0);
  });

  test("blends recorded waits with the expected duration", () => {
    visit(1, "served", 300, 32);
    visit(1, "served", 200, 22);
    const profile = getServiceWaitProfile(1);
    expect(profile.sampleSize).toBe(2);
    expect(profile.recordedAverage).toBe(27);
    expect(profile.minutesPerStudent).toBe((20 * PRIOR_WEIGHT + 54) / (PRIOR_WEIGHT + 2));
    expect(profile.source).toBe("history");
    expect(predictWait(1, 3).estimatedWaitMinutes).toBe(Math.round(2 * profile.minutesPerStudent));
  });

  test("divides a recorded wait by the number of students who were ahead", () => {
    const other = createStudent("ahead@example.com");
    visit(2, "served", 120, 20, other.id);
    visit(2, "served", 110, 30);
    visit(2, "waiting", 100, 0, createStudent("still@example.com").id);
    const profile = getServiceWaitProfile(2);
    expect(profile.sampleSize).toBe(2);
    expect(profile.recordedAverage).toBe(17.5);
  });

  test("ignores visits that were not served, too short, too long, or too old", () => {
    visit(1, "left", 90, 15);
    visit(1, "removed", 80, 15);
    visit(1, "served", 70, 0.5);
    visit(1, "served", 60 + 200, 200);
    visit(1, "served", (HISTORY_WINDOW_DAYS + 1) * 24 * 60, 25);
    expect(getServiceWaitProfile(1).sampleSize).toBe(0);
    expect(getServiceWaitProfile(1).source).toBe("default");
  });

  test("keeps history for each service separate and handles unknown input", () => {
    visit(3, "served", 50, 45);
    expect(getServiceWaitProfile(3).sampleSize).toBe(1);
    expect(getServiceWaitProfile(1).sampleSize).toBe(0);
    expect(getServiceWaitProfile(999)).toBeNull();
    expect(predictWait(1, 0)).toBeNull();
    expect(predictWait(1, "2")).toBeNull();
  });

  test("follows changes to a service's expected duration", () => {
    const service = store.services.find((item) => item.id === 4);
    const original = service.expectedDuration;
    service.expectedDuration = 8;
    expect(predictWait(4, 3).estimatedWaitMinutes).toBe(16);
    service.expectedDuration = original;
  });
});

describe("wait prediction through the student queue API", () => {
  test("the service list and queue status report the learned wait", async () => {
    const { agent, user } = await studentSession("prediction-api@example.com");
    visit(1, "served", 400, 40, user.id);
    visit(1, "served", 300, 40, user.id);

    const services = await agent.get("/api/queue/services").expect(200);
    const fafsa = services.body.services.find((item) => item.id === 1);
    expect(fafsa).toMatchObject({ people: 3, waitSampleSize: 2, waitSource: "history" });
    expect(fafsa.minutesPerStudent).toBe(30);
    expect(fafsa.waitMinutes).toBe(90);

    const joined = await agent.post("/api/queue/join").send({ serviceID: 1 }).expect(201);
    expect(joined.body.queueData).toMatchObject({
      position: 4,
      estWaitMinutes: 90,
      waitPrediction: { minutesPerStudent: 30, expectedDuration: 20, recordedAverage: 40, sampleSize: 2, source: "history" }
    });

    const status = await agent.get("/api/queue/status/me").expect(200);
    expect(status.body.status.estWaitMinutes).toBe(90);
    expect(status.body.status.waitPrediction.source).toBe("history");
  });

  test("a served visit through the API feeds the next prediction once it has a realistic length", async () => {
    const admin = await staffSession();
    const { agent, user } = await studentSession("served-api@example.com");
    store.queues[2] = [];
    const joined = await agent.post("/api/queue/join").send({ serviceID: 2 }).expect(201);
    await admin.post("/api/queues/2/serve-next").send({ role: "admin" }).expect(200);
    expect(getServiceWaitProfile(2).sampleSize).toBe(0);

    const entryId = joined.body.queueData.entryID;
    setTimes.run(
      new Date(Date.now() - 45 * minute).toISOString(),
      new Date(Date.now() - 15 * minute).toISOString(),
      entryId
    );
    expect(getServiceWaitProfile(2)).toMatchObject({ sampleSize: 1, recordedAverage: 30 });
    expect(user.id).toBeGreaterThan(0);
  });
});
