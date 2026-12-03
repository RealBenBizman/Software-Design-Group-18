import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "../../utils/api";

// Same backend address used by utils/api.js. CSV downloads need the raw
// response instead of JSON, so they call fetch directly.
const API_BASE = "http://localhost:3001";

const emptyFilters = { serviceId: "", from: "", to: "", outcome: "" };

const TABS = [
  {
    id: "users",
    label: "Queue Participation",
    title: "User Queue History",
    description: "Every queue visit saved in QueueHistory, newest first.",
    filename: "queuesmart-user-history.csv",
  },
  {
    id: "services",
    label: "Service Activity",
    title: "Service & Queue Activity",
    description: "Each service with its queue status, staff working and visit totals.",
    filename: "queuesmart-service-report.csv",
  },
  {
    id: "statistics",
    label: "Queue Statistics",
    title: "Queue Usage by Service",
    description: "Visits, outcomes and wait times grouped by service.",
    filename: "queuesmart-queue-statistics.csv",
  },
  {
    id: "issues",
    label: "Issue Reports",
    title: "Submitted Issue Reports",
    description: "Problems reported by students from the Report an Issue page.",
  },
];

const OUTCOMES = ["waiting", "served", "left", "removed"];

// The date inputs are the admin's local days; the API stores UTC times, so
// send the exact start and end of each local day.
const localDayStart = (date) => new Date(`${date}T00:00:00`).toISOString();
const localDayEnd = (date) => new Date(`${date}T23:59:59.999`).toISOString();
const localToday = () => new Date().toLocaleDateString("en-CA");

function buildQuery(filters, includeOutcome) {
  const params = new URLSearchParams();
  if (filters.serviceId) params.set("serviceId", filters.serviceId);
  if (filters.from) params.set("from", localDayStart(filters.from));
  if (filters.to) params.set("to", localDayEnd(filters.to));
  if (includeOutcome && filters.outcome) params.set("outcome", filters.outcome);
  const text = params.toString();
  return text ? `?${text}` : "";
}

const formatDateTime = (value) =>
  value
    ? new Date(value).toLocaleString([], {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "—";

const formatMinutes = (value) => (value === null || value === undefined ? "—" : `${value} min`);

function OutcomeBadge({ outcome }) {
  const className =
    outcome === "served" || outcome === "open"
      ? "admin-status-open"
      : outcome === "waiting"
        ? "admin-student-status"
        : "admin-status-closed";
  return <span className={className}>{outcome}</span>;
}

function EmptyRow({ colSpan, text }) {
  return (
    <tr>
      <td colSpan={colSpan} className="admin-empty-table">
        {text}
      </td>
    </tr>
  );
}

function UserHistoryTable({ rows }) {
  return (
    <>
      <div className="admin-desktop-table">
        <table>
          <thead>
            <tr>
              <th>User</th>
              <th>Service</th>
              <th>Joined</th>
              <th>Ended / Served</th>
              <th>Time in Queue</th>
              <th>Outcome</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <EmptyRow colSpan={6} text="No queue history matches these filters." />
            )}
            {rows.map((row) => (
              <tr key={row.historyId}>
                <td>
                  <strong>{row.userName || "—"}</strong>
                  <br />
                  <small className="admin-report-muted">{row.email}</small>
                </td>
                <td>{row.serviceName || `Service #${row.serviceId}`}</td>
                <td>{formatDateTime(row.joinedAt)}</td>
                <td>{formatDateTime(row.endedAt)}</td>
                <td>{formatMinutes(row.minutesInQueue)}</td>
                <td>
                  <OutcomeBadge outcome={row.outcome} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="admin-mobile-report-list">
        {rows.length === 0 && (
          <div className="admin-mobile-report-card">No queue history matches these filters.</div>
        )}
        {rows.map((row) => (
          <article className="admin-mobile-report-card" key={row.historyId}>
            <div className="admin-mobile-report-top">
              <strong>{row.userName || row.email}</strong>
              <OutcomeBadge outcome={row.outcome} />
            </div>
            <p>{row.serviceName}</p>
            <small>
              Joined {formatDateTime(row.joinedAt)} · Ended {formatDateTime(row.endedAt)} ·{" "}
              {formatMinutes(row.minutesInQueue)}
            </small>
          </article>
        ))}
      </div>
    </>
  );
}

function ServiceActivityTable({ rows }) {
  return (
    <>
      <div className="admin-desktop-table">
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Service</th>
              <th>Queue</th>
              <th>Staff Working</th>
              <th>Visits</th>
              <th>Users</th>
              <th>Waiting</th>
              <th>Served</th>
              <th>Left</th>
              <th>Removed</th>
              <th>Last Activity</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <EmptyRow colSpan={11} text="No services match these filters." />}
            {rows.map((row) => (
              <tr key={row.serviceId}>
                <td>{row.serviceId}</td>
                <td>
                  <strong>{row.serviceName}</strong>
                  <br />
                  <small className="admin-report-muted">
                    {row.expectedDuration} min · {row.priority} priority
                  </small>
                </td>
                <td>
                  <OutcomeBadge outcome={row.queueStatus} />
                </td>
                <td>{row.staffWorking}</td>
                <td>{row.totalVisits}</td>
                <td>{row.uniqueUsers}</td>
                <td>{row.waiting}</td>
                <td>{row.served}</td>
                <td>{row.left}</td>
                <td>{row.removed}</td>
                <td>{formatDateTime(row.lastActivity)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="admin-mobile-report-list">
        {rows.map((row) => (
          <article className="admin-mobile-report-card" key={row.serviceId}>
            <div className="admin-mobile-report-top">
              <strong>
                #{row.serviceId} {row.serviceName}
              </strong>
              <OutcomeBadge outcome={row.queueStatus} />
            </div>
            <p>
              {row.totalVisits} visits · {row.uniqueUsers} users · {row.served} served ·{" "}
              {row.left} left · {row.removed} removed · {row.waiting} waiting
            </p>
            <small>
              {row.staffWorking} staff working · last activity {formatDateTime(row.lastActivity)}
            </small>
          </article>
        ))}
      </div>
    </>
  );
}

function StatisticsTable({ statistics }) {
  const rows = statistics?.byService || [];
  const summary = statistics?.summary;

  return (
    <>
      <div className="admin-desktop-table">
        <table>
          <thead>
            <tr>
              <th>Service</th>
              <th>Visits</th>
              <th>Users</th>
              <th>Served</th>
              <th>Left</th>
              <th>Removed</th>
              <th>Waiting</th>
              <th>Average Wait</th>
              <th>Longest Wait</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <EmptyRow colSpan={9} text="No queue activity matches these filters." />
            )}
            {rows.map((row) => (
              <tr key={row.serviceId}>
                <td>{row.serviceName || `Service #${row.serviceId}`}</td>
                <td>{row.totalVisits}</td>
                <td>{row.uniqueUsers}</td>
                <td>{row.served}</td>
                <td>{row.left}</td>
                <td>{row.removed}</td>
                <td>{row.waiting}</td>
                <td>{formatMinutes(row.averageWaitMinutes)}</td>
                <td>{formatMinutes(row.longestWaitMinutes)}</td>
              </tr>
            ))}
            {rows.length > 0 && summary && (
              <tr className="admin-report-total">
                <td>All services</td>
                <td>{summary.totalVisits}</td>
                <td>{summary.uniqueUsers}</td>
                <td>{summary.served}</td>
                <td>{summary.left}</td>
                <td>{summary.removed}</td>
                <td>{summary.waiting}</td>
                <td>{formatMinutes(summary.averageWaitMinutes)}</td>
                <td>{formatMinutes(summary.longestWaitMinutes)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="admin-mobile-report-list">
        {rows.map((row) => (
          <article className="admin-mobile-report-card" key={row.serviceId}>
            <div className="admin-mobile-report-top">
              <strong>{row.serviceName}</strong>
              <span>{row.totalVisits} visits</span>
            </div>
            <p>
              {row.served} served · {row.left} left · {row.removed} removed · {row.waiting} waiting
            </p>
            <small>
              Average wait {formatMinutes(row.averageWaitMinutes)} · longest{" "}
              {formatMinutes(row.longestWaitMinutes)}
            </small>
          </article>
        ))}
      </div>
    </>
  );
}

function IssueReportsTable({ reports, onUpdateReportStatus }) {
  const statusSelect = (report) => (
    <select
      className="admin-status-select"
      value={report.status}
      onChange={(event) => onUpdateReportStatus(report.id, event.target.value)}
    >
      <option value="open">Open</option>
      <option value="reviewing">Reviewing</option>
      <option value="resolved">Resolved</option>
    </select>
  );

  return (
    <>
      <div className="admin-desktop-table">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>User</th>
              <th>Category</th>
              <th>Description</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {reports.length === 0 && <EmptyRow colSpan={5} text="No issue reports have been submitted." />}
            {reports.map((report) => (
              <tr key={report.id}>
                <td>{report.date || "—"}</td>
                <td>{report.user}</td>
                <td>{report.category}</td>
                <td>
                  {report.subject && (
                    <strong>
                      {report.subject}
                      <br />
                    </strong>
                  )}
                  {report.description}
                </td>
                <td>{statusSelect(report)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="admin-mobile-report-list">
        {reports.map((report) => (
          <article className="admin-mobile-report-card" key={report.id}>
            <div className="admin-mobile-report-top">
              <strong>Report #{report.id}</strong>
              <span>{report.date || "—"}</span>
            </div>
            <h3>{report.category}</h3>
            {report.subject && <strong>{report.subject}</strong>}
            <p>{report.description}</p>
            <small>Submitted by {report.user}</small>
            {statusSelect(report)}
          </article>
        ))}
      </div>
    </>
  );
}

function Reports({ services, reports, onUpdateReportStatus }) {
  const [tab, setTab] = useState("users");
  const [draft, setDraft] = useState(emptyFilters);
  const [filters, setFilters] = useState(emptyFilters);
  const [refreshKey, setRefreshKey] = useState(0);
  const [result, setResult] = useState({
    key: null,
    error: "",
    data: { users: [], services: [], statistics: null },
  });
  const [actionError, setActionError] = useState("");
  const [downloading, setDownloading] = useState(false);

  const activeTab = TABS.find((item) => item.id === tab);

  // The page is loading until the result for the current filters arrives.
  const requestKey = `${JSON.stringify(filters)}#${refreshKey}`;
  const loading = result.key !== requestKey;
  const { data } = result;
  const error = actionError || result.error;

  // Load all three reports from SQLite whenever the applied filters change.
  useEffect(() => {
    const controller = new AbortController();
    const get = (path) => apiRequest(path, { signal: controller.signal });

    Promise.all([
      get(`/api/reports/users${buildQuery(filters, true)}`),
      get(`/api/reports/services${buildQuery(filters, false)}`),
      get(`/api/reports/statistics${buildQuery(filters, false)}`),
    ])
      .then(([users, serviceReport, statistics]) => {
        setResult({
          key: requestKey,
          error: "",
          data: { users: users.rows, services: serviceReport.rows, statistics },
        });
      })
      .catch((loadError) => {
        if (loadError.name === "AbortError") return;
        setResult((current) => ({
          ...current,
          key: requestKey,
          error: loadError.message || "Could not load the reports.",
        }));
      });

    return () => controller.abort();
  }, [filters, requestKey]);

  const summary = data.statistics?.summary;

  const statCards = useMemo(
    () => [
      { label: "queue visits", value: summary?.totalVisits ?? 0 },
      { label: "still waiting", value: summary?.waiting ?? 0 },
      { label: "users served", value: summary?.served ?? 0 },
      {
        label: "average wait (served)",
        value: formatMinutes(summary?.averageWaitMinutes),
      },
      {
        label: "left / removed",
        value: `${summary?.left ?? 0} / ${summary?.removed ?? 0}`,
      },
    ],
    [summary],
  );

  const changeDraft = (event) => {
    const { name, value } = event.target;
    setDraft((current) => ({ ...current, [name]: value }));
  };

  const applyFilters = (event) => {
    event.preventDefault();
    if (draft.from && draft.to && draft.from > draft.to) {
      setActionError("The start date must be on or before the end date.");
      return;
    }
    setActionError("");
    setFilters({ ...draft });
  };

  const clearFilters = () => {
    setActionError("");
    setDraft(emptyFilters);
    setFilters(emptyFilters);
  };

  // Daily report: everything that happened today, keeping the other filters.
  const showToday = () => {
    const today = localToday();
    const next = { ...draft, from: today, to: today };
    setActionError("");
    setDraft(next);
    setFilters(next);
  };

  const downloadCsv = useCallback(async () => {
    if (!activeTab?.filename) return;
    setDownloading(true);
    setActionError("");
    try {
      const query = buildQuery(filters, tab === "users");
      const response = await fetch(`${API_BASE}/api/reports/${tab}/export${query}`, {
        credentials: "include",
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.errors?.join(" ") || body.error || "Could not export the report.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = activeTab.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (downloadError) {
      setActionError(downloadError.message || "Could not export the report.");
    } finally {
      setDownloading(false);
    }
  }, [activeTab, filters, tab]);

  const filtersApplied = Object.values(filters).some(Boolean);
  const serviceName = services.find((service) => String(service.id) === filters.serviceId)?.name;

  return (
    <section className="admin-page">
      <div className="admin-page-heading">
        <div>
          <p className="admin-eyebrow">reports</p>
          <h2>Reports & Activity</h2>
          <p>Queue participation, service activity and usage statistics from the QueueSmart database.</p>
        </div>
      </div>

      <form className="admin-queue-toolbar admin-report-filters" onSubmit={applyFilters}>
        <label>
          Service
          <select name="serviceId" value={draft.serviceId} onChange={changeDraft}>
            <option value="">All services</option>
            {services.map((service) => (
              <option key={service.id} value={String(service.id)}>
                {service.name}
              </option>
            ))}
          </select>
        </label>

        <label>
          From
          <input type="date" name="from" value={draft.from} max={draft.to || undefined} onChange={changeDraft} />
        </label>

        <label>
          To
          <input type="date" name="to" value={draft.to} min={draft.from || undefined} onChange={changeDraft} />
        </label>

        <label>
          Outcome
          <select name="outcome" value={draft.outcome} onChange={changeDraft}>
            <option value="">All outcomes</option>
            {OUTCOMES.map((outcome) => (
              <option key={outcome} value={outcome}>
                {outcome}
              </option>
            ))}
          </select>
        </label>

        <div className="admin-report-filter-actions">
          <button type="submit" className="admin-button-primary">
            Apply
          </button>
          <button type="button" className="admin-button-light" onClick={showToday}>
            Today
          </button>
          <button type="button" className="admin-button-light" onClick={clearFilters}>
            Clear
          </button>
        </div>
      </form>

      <p className="admin-report-note">
        {filtersApplied
          ? `Showing ${serviceName || "all services"}${filters.from ? ` from ${filters.from}` : ""}${
              filters.to ? ` to ${filters.to}` : ""
            }${filters.outcome ? ` · outcome filter applies to Queue Participation only` : ""}.`
          : "Showing all recorded queue activity."}{" "}
        Visits are dated by when the student joined, in your local time.
      </p>

      {error && <div className="admin-form-error">{error}</div>}

      <div className="admin-stats-grid admin-report-stats">
        {statCards.map((card) => (
          <article className="admin-stat-card" key={card.label}>
            <span>{card.label}</span>
            <strong>{loading && !summary ? "…" : card.value}</strong>
          </article>
        ))}
      </div>

      {summary && summary.served > summary.waitSamples && (
        <p className="admin-report-note">
          Average wait uses {summary.waitSamples} of {summary.served} served visits; the others were
          recorded without a join time.
        </p>
      )}

      <div className="admin-report-tabs" role="tablist">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={tab === item.id ? "admin-report-tab-active" : ""}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="admin-panel">
        <div className="admin-panel-heading">
          <div>
            <p className="admin-card-label">{activeTab.label}</p>
            <h3>{activeTab.title}</h3>
            <p className="admin-report-muted">{activeTab.description}</p>
          </div>

          {activeTab.filename && (
            <div className="admin-row-actions">
              <button
                type="button"
                className="admin-button-light"
                onClick={() => setRefreshKey((key) => key + 1)}
                disabled={loading}
              >
                Refresh
              </button>
              <button
                type="button"
                className="admin-button-primary"
                onClick={downloadCsv}
                disabled={downloading}
              >
                {downloading ? "Exporting…" : "Export CSV"}
              </button>
            </div>
          )}
        </div>

        {tab === "users" && <UserHistoryTable rows={data.users} />}
        {tab === "services" && <ServiceActivityTable rows={data.services} />}
        {tab === "statistics" && <StatisticsTable statistics={data.statistics} />}
        {tab === "issues" && (
          <IssueReportsTable reports={reports} onUpdateReportStatus={onUpdateReportStatus} />
        )}
      </div>
    </section>
  );
}

export default Reports;
