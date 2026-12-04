import express from "express";
import { store } from "../data/store.js";
import { findServiceById } from "../data/serviceRepository.js";
import { estimateWait } from "../utils/waitTime.js";
import { recordQueueFinished } from "../services/queueActivity.js";
import { createQueueNotification, notifyAlmostReady } from "../services/notificationService.js";
import { updateQueueEntryStatus, syncQueuePositions } from "../data/queueEntryRepository.js";

import { requireAuth, requireRole } from "../middleware/authMiddleware.js";
import { canManageService } from "../middleware/staffAccess.js";

const router = express.Router();
router.use(requireAuth, requireRole("admin", "employee"));

// Services come from SQLite. Queue entries stay in store.queues until the
// student join route saves them to QueueEntry.
function getService(serviceId) {
  return Number.isSafeInteger(serviceId) ? findServiceById(serviceId) : null;
}

router.get("/:serviceId", (req, res) => {
  const serviceId = Number(req.params.serviceId);
  const service = getService(serviceId);

  if (!service) {
    return res.status(404).json({ error: "service not found" });
  }

  const queue = store.queues[serviceId] || [];

  res.json({
    service,
    queue,
    count: queue.length
  });
});

router.get("/:serviceId/wait-time/:position", (req, res) => {
  const serviceId = Number(req.params.serviceId);
  const position = Number(req.params.position);
  const service = getService(serviceId);

  if (!service) {
    return res.status(404).json({ error: "service not found" });
  }

  if (!Number.isInteger(position) || position < 1) {
    return res.status(400).json({ error: "position must be at least 1" });
  }

  const estimatedWait = estimateWait(position, service.expectedDuration);

  res.json({
    serviceId,
    position,
    expectedDuration: service.expectedDuration,
    estimatedWait
  });
});

router.post("/:serviceId/serve-next", (req, res) => {
  const serviceId = Number(req.params.serviceId);

  if (!getService(serviceId)) {
    return res.status(404).json({ error: "service not found" });
  }

  if (!canManageService(req.user, serviceId)) {
    return res.status(403).json({ error: "you cannot manage this queue" });
  }

  const queue = store.queues[serviceId] || [];

  if (queue.length === 0) {
    return res.status(400).json({ error: "queue is empty" });
  }

  const servedUser = queue.shift();
  servedUser.status = "served";
  store.activity.studentsServed += 1;
  recordQueueFinished(serviceId, servedUser, "served");

  res.json({
    message: "next user is now being served",
    servedUser,
    queue
  });
});

router.delete("/:serviceId/users/:userId", (req, res) => {
  const serviceId = Number(req.params.serviceId);
  const userId = Number(req.params.userId);

  if (!getService(serviceId)) {
    return res.status(404).json({ error: "service not found" });
  }

  if (!canManageService(req.user, serviceId)) {
    return res.status(403).json({ error: "you cannot manage this queue" });
  }

  const queue = store.queues[serviceId] || [];
  const index = queue.findIndex((user) => user.id === userId);

  if (index === -1) {
    return res.status(404).json({ error: "queue user not found" });
  }

  const removed = queue.splice(index, 1)[0];
  recordQueueFinished(serviceId, removed, "removed");

  res.json({
    message: "user removed from queue",
    removed,
    queue
  });
});

router.patch("/:serviceId/users/:userId/status", (req, res) => {
  const serviceId = Number(req.params.serviceId);
  const userId = Number(req.params.userId);

  if (!canManageService(req.user, serviceId)) {
    return res.status(403).json({ error: "you cannot manage this queue" });
  }

  if (!["waiting", "almost ready"].includes(req.body.status)) {
    return res.status(400).json({
      error: "status must be waiting or almost ready"
    });
  }

  const queue = store.queues[serviceId] || [];
  const user = queue.find((item) => item.id === userId);

  if (!user) {
    return res.status(404).json({ error: "queue user not found" });
  }

  user.status = req.body.status;
  updateQueueEntryStatus(user.id, user.status);
  if (user.status === "almost ready") {
    createQueueNotification(serviceId, user, "almost-ready");
  }
  res.json(user);
});

router.patch("/:serviceId/reorder", (req, res) => {
  const serviceId = Number(req.params.serviceId);

  if (!canManageService(req.user, serviceId)) {
    return res.status(403).json({ error: "you cannot manage this queue" });
  }

  const { fromIndex, toIndex } = req.body;
  const queue = store.queues[serviceId] || [];

  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= queue.length ||
    toIndex >= queue.length
  ) {
    return res.status(400).json({ error: "invalid queue positions" });
  }

  const [user] = queue.splice(fromIndex, 1);
  queue.splice(toIndex, 0, user);
  syncQueuePositions(serviceId);
  notifyAlmostReady(serviceId);

  res.json(queue);
});

export default router;
