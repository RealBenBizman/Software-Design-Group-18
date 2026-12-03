import express from "express";
import { store } from "../data/store.js";
import {
  getUserParticipationReport,
  getServiceActivityReport,
  getQueueStatistics
} from "../data/reportRepository.js";
import { updateIssueReportStatus } from "../data/issueReportRepository.js";
import { HISTORY_OUTCOMES } from "../services/historyService.js";
import { toCsv } from "../utils/csv.js";

import { requireAuth, requireRole } from "../middleware/authMiddleware.js";

const router = express.Router();
router.use(requireAuth, requireRole("admin"));

// ---------------------------------------------------------------------------
// Student issue reports (submitted from the student "Report an Issue" page)
// ---------------------------------------------------------------------------

router.get("/", (req, res) => {
  res.json(store.reports);
});

router.patch("/:id/status", (req, res) => {
  const reportId = Number(req.params.id);
  const report = store.reports.find((item) => item.id === reportId);

  if (!report) {
    return res.status(404).json({ error: "report not found" });
  }

  if (!["open", "reviewing", "resolved"].includes(req.body.status)) {
    return res.status(400).json({ error: "invalid report status" });
  }

  report.status = req.body.status;
  updateIssueReportStatus(report.id, report.status);
  res.json(report);
});

// ---------------------------------------------------------------------------
// Reporting module: queue participation, service activity and statistics.
// All data comes from SQLite through reportRepository.js.
// ---------------------------------------------------------------------------

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

function isRealDate(text) {
  if (!DATE_PATTERN.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

// Accept a UTC day (YYYY-MM-DD) or an exact UTC timestamp. Returns the
// normalised value, or null when it is not valid.
function readDateBound(text) {
  if (isRealDate(text)) return text;
  if (!TIMESTAMP_PATTERN.test(text)) return null;
  const date = new Date(text);
  if (Number.isNaN(date.getTime()) || !date.toISOString().startsWith(text.slice(0, 10))) {
    return null;
  }
  return date.toISOString();
}

// Read ?serviceId=&from=&to=&outcome= and report any bad values.
export function parseReportFilters(query) {
  const filters = {};
  const errors = [];
  const read = (name) => {
    const value = query[name];
    if (value === undefined || value === "") return undefined;
    if (typeof value !== "string") {
      errors.push(`${name} must be given once`);
      return undefined;
    }
    return value.trim();
  };

  const serviceId = read("serviceId");
  if (serviceId !== undefined) {
    const id = Number(serviceId);
    if (/^\d+$/.test(serviceId) && Number.isSafeInteger(id) && id > 0) {
      filters.serviceId = id;
    } else {
      errors.push("serviceId must be a positive integer");
    }
  }

  for (const name of ["from", "to"]) {
    const value = read(name);
    if (value === undefined) continue;
    const bound = readDateBound(value);
    if (bound) {
      filters[name] = bound;
    } else {
      errors.push(`${name} must be a date (YYYY-MM-DD) or a UTC timestamp`);
    }
  }

  // A date-only "to" means the end of that day.
  const toEnd = filters.to && filters.to.length === 10 ? `${filters.to}T23:59:59.999Z` : filters.to;
  if (filters.from && toEnd && filters.from > toEnd) {
    errors.push("from must be on or before to");
  }

  const outcome = read("outcome");
  if (outcome !== undefined) {
    if (HISTORY_OUTCOMES.includes(outcome)) {
      filters.outcome = outcome;
    } else {
      errors.push(`outcome must be one of: ${HISTORY_OUTCOMES.join(", ")}`);
    }
  }

  return { filters, errors };
}

const statisticColumns = [
  { header: "Service ID", value: (row) => row.serviceId },
  { header: "Service", value: (row) => row.serviceName },
  { header: "Queue Visits", value: (row) => row.totalVisits },
  { header: "Unique Users", value: (row) => row.uniqueUsers },
  { header: "Served", value: (row) => row.served },
  { header: "Left", value: (row) => row.left },
  { header: "Removed", value: (row) => row.removed },
  { header: "Still Waiting", value: (row) => row.waiting },
  { header: "Average Wait (min)", value: (row) => row.averageWaitMinutes },
  { header: "Longest Wait (min)", value: (row) => row.longestWaitMinutes },
  { header: "Served Visits With Wait Data", value: (row) => row.waitSamples }
];

// Each report has a loader, CSV columns and an export file name.
const reports = {
  users: {
    load: (filters) => ({ rows: getUserParticipationReport(filters) }),
    filename: "queuesmart-user-history.csv",
    csvRows: (data) => data.rows,
    columns: [
      { header: "History ID", value: (row) => row.historyId },
      { header: "User Name", value: (row) => row.userName },
      { header: "User Email", value: (row) => row.email },
      { header: "Service ID", value: (row) => row.serviceId },
      { header: "Service", value: (row) => row.serviceName },
      { header: "Queue Entry ID", value: (row) => row.queueEntryId },
      { header: "Outcome", value: (row) => row.outcome },
      { header: "Joined At (UTC)", value: (row) => row.joinedAt },
      { header: "Ended At (UTC)", value: (row) => row.endedAt },
      { header: "Minutes In Queue", value: (row) => row.minutesInQueue }
    ]
  },
  services: {
    load: (filters) => ({ rows: getServiceActivityReport(filters) }),
    filename: "queuesmart-service-report.csv",
    csvRows: (data) => data.rows,
    columns: [
      { header: "Service ID", value: (row) => row.serviceId },
      { header: "Service", value: (row) => row.serviceName },
      { header: "Queue Status", value: (row) => row.queueStatus },
      { header: "Expected Duration (min)", value: (row) => row.expectedDuration },
      { header: "Priority", value: (row) => row.priority },
      { header: "Staff Working", value: (row) => row.staffWorking },
      { header: "Queue Visits", value: (row) => row.totalVisits },
      { header: "Unique Users", value: (row) => row.uniqueUsers },
      { header: "Still Waiting", value: (row) => row.waiting },
      { header: "Served", value: (row) => row.served },
      { header: "Left", value: (row) => row.left },
      { header: "Removed", value: (row) => row.removed },
      { header: "Last Activity (UTC)", value: (row) => row.lastActivity }
    ]
  },
  statistics: {
    load: (filters) => getQueueStatistics(filters),
    filename: "queuesmart-queue-statistics.csv",
    // One row per service, then an "All services" total row.
    csvRows: (data) => [
      ...data.byService,
      { serviceId: "", serviceName: "All services", ...data.summary }
    ],
    columns: statisticColumns
  }
};

function withFilters(handler) {
  return (req, res) => {
    const { filters, errors } = parseReportFilters(req.query);
    if (errors.length > 0) {
      return res.status(400).json({ errors });
    }
    return handler(req, res, filters);
  };
}

for (const [name, report] of Object.entries(reports)) {
  router.get(`/${name}`, withFilters((req, res, filters) => {
    res.json({ filters, ...report.load(filters) });
  }));

  router.get(`/${name}/export`, withFilters((req, res, filters) => {
    const csv = toCsv(report.columns, report.csvRows(report.load(filters)));
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="${report.filename}"`);
    // Excel needs the byte order mark to read names with accents correctly.
    res.send(`﻿${csv}`);
  }));
}

export default router;
