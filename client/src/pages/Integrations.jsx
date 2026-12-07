import { useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import api from "../api";
import AppShell from "../components/AppShell";
import JobDetailModal from "../components/JobDetailModal";
import { useAuth } from "../context/AuthContext";
import toast from "react-hot-toast";
import { parseJobEmail } from "../utils/emailParser";
import { getAccessToken } from "../utils/auth";
import { safeWebUrl } from "../utils/links";

function formatDeadlineShort(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function Integrations() {
  const { isAdmin } = useAuth(false);
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const [connected, setConnected] = useState(false);
  const [isChecking, setIsChecking] = useState(true);
  const [isScanning, setIsScanning] = useState(false);
  const [opportunities, setOpportunities] = useState([]);
  const [results, setResults] = useState(null);
  const [scanStats, setScanStats] = useState(null);
  const [syncMessage, setSyncMessage] = useState("");
  const [lastSyncAt, setLastSyncAt] = useState(null);
  const [savingId, setSavingId] = useState(null);
  const [oppActionId, setOppActionId] = useState(null);
  const [previewOpp, setPreviewOpp] = useState(null);
  const [selectedJobId, setSelectedJobId] = useState(null);

  useEffect(() => {
    const status = searchParams.get("gmail");

    if (status === "connected") {
      toast.success("Gmail connected");
    } else if (status === "no_refresh_token") {
      toast.error(
        "Google didn't return a fresh permission grant. Remove TrackTrail's access at myaccount.google.com/permissions and try connecting again."
      );
    } else if (status === "error") {
      toast.error("Couldn't connect Gmail. Please try again.");
    }

    if (status) {
      searchParams.delete("gmail");
      setSearchParams(searchParams, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadPersistedOpportunities = async () => {
    try {
      const oppRes = await api.get("/gmail/opportunities");
      const items = oppRes?.data?.data;
      if (Array.isArray(items)) setOpportunities(items);
    } catch {
      // Keep graceful if test mocks /gmail/status only
    }
  };

  useEffect(() => {
    const checkStatus = async () => {
      try {
        const res = await api.get("/gmail/status");
        const isConn = Boolean(res?.data?.connected);
        setConnected(isConn);
        if (res?.data?.lastSyncAt) setLastSyncAt(res.data.lastSyncAt);
        if (res?.data?.lastSyncStats) setScanStats(res.data.lastSyncStats);
        if (isConn) {
          await loadPersistedOpportunities();
        }
      } catch (err) {
        console.error(err);
      } finally {
        setIsChecking(false);
      }
    };

    checkStatus();
  }, []);

  const connectGmail = async () => {
    try {
      const res = await api.get("/gmail/auth-url", { params: { returnTo: `${location.pathname}${location.search}` } });

      const token = getAccessToken();
      if (token) {
        sessionStorage.setItem("tracktrail:web-oauth-handoff", JSON.stringify({
          token,
          expiresAt: Date.now() + 10 * 60 * 1000,
        }));
      }

      window.location.href = res.data.url;
    } catch (err) {
      toast.error(
        err.response?.data?.message ||
          "Gmail integration isn't configured on the backend yet"
      );
    }
  };

  const disconnectGmail = async () => {
    try {
      await api.post("/gmail/disconnect");
      setConnected(false);
      setResults(null);
      setOpportunities([]);
      setScanStats(null);
      setSyncMessage("");
      setLastSyncAt(null);
      toast.success("Gmail disconnected");
    } catch {
      toast.error("Failed to disconnect");
    }
  };

  const syncGmail = async ({ forceRescan = false } = {}) => {
    try {
      setIsScanning(true);
      const res = await api.post("/gmail/sync", { days: 30, forceRescan });
      const data = res?.data || {};
      const nextOpps = Array.isArray(data.opportunities) ? data.opportunities : [];
      const appUpdates = Array.isArray(data.applicationUpdates || data.messages)
        ? (data.applicationUpdates || data.messages)
        : [];

      const parsed = appUpdates.map((msg) => {
        const local = parseJobEmail(`${msg.subject || ""}\n${msg.snippet || ""}`);
        return {
          ...msg,
          id: msg.messageId || msg.id,
          parsed: {
            ...local,
            company: msg.company || local.company,
            role: msg.role || local.role,
            status: msg.status || local.status,
            contactEmail: msg.contactEmail || null,
          },
        };
      });

      setOpportunities(nextOpps);
      setResults(parsed);
      setScanStats(data.stats || null);
      setSyncMessage(data.message || "");
      setLastSyncAt(new Date().toISOString());

      if (data.status === "EMPTY_MAILBOX_WINDOW") {
        toast(data.message || "No matching job or internship emails found in the last 30 days", { icon: "📭" });
      } else if (data.message) {
        toast.success(data.message);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Gmail sync failed");
    } finally {
      setIsScanning(false);
    }
  };

  const handleSaveOpportunity = async (opp) => {
    try {
      setOppActionId(`save-${opp.id}`);
      const res = await api.post(`/gmail/opportunities/${opp.id}/save`);
      const updated = res.data?.opportunity;
      setOpportunities((prev) => prev.map((o) => (o.id === opp.id ? { ...o, ...(updated || {}), status: "saved" } : o)));
      toast.success(`Saved "${opp.title}"`);
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to save opportunity");
    } finally {
      setOppActionId(null);
    }
  };

  const handleTrackOpportunity = async (opp) => {
    try {
      setOppActionId(`track-${opp.id}`);
      const res = await api.post(`/gmail/opportunities/${opp.id}/track`, { status: "Interested" });
      const updated = res.data?.opportunity;
      setOpportunities((prev) => prev.map((o) => (o.id === opp.id ? { ...o, ...(updated || {}), status: "applied" } : o)));
      toast.success(`Added "${opp.title}" to your applications`);
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to add to pipeline");
    } finally {
      setOppActionId(null);
    }
  };

  const handleDismissOpportunity = async (opp) => {
    try {
      setOppActionId(`dismiss-${opp.id}`);
      await api.post(`/gmail/opportunities/${opp.id}/dismiss`);
      setOpportunities((prev) => prev.filter((o) => o.id !== opp.id));
      toast.success("Opportunity dismissed");
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to dismiss");
    } finally {
      setOppActionId(null);
    }
  };

  const openOpportunityDetails = (opp) => {
    if (opp.engineJobId) {
      setPreviewOpp(null);
      setSelectedJobId(opp.engineJobId);
    } else {
      setSelectedJobId(null);
      setPreviewOpp(opp);
    }
  };

  const addToPipeline = async (item) => {
    try {
      setSavingId(item.id);
      await api.post("/jobs", {
        company: item.parsed.company || "Unknown company",
        role: item.parsed.role || "Unknown role",
        status: item.parsed.status,
        interviewDate: item.parsed.interviewDate,
        notes: `From email: "${item.subject}"${item.parsed.contactEmail ? ` · Contact: ${item.parsed.contactEmail}` : ""}`,
        sourceName: "gmail",
        sourceUrl: item.applyUrl || item.originalUrl || null,
        externalJobId: item.id || null,
      });
      toast.success(isAdmin ? "Published globally for all users" : "Added to your pipeline");
      setResults((prev) => prev.filter((r) => r.id !== item.id));
    } catch {
      toast.error("Failed to save");
    } finally {
      setSavingId(null);
    }
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <button
          onClick={() => navigate(isAdmin ? "/admin" : "/dashboard")}
          className="mb-6 text-sm font-semibold text-slate-500 dark:text-slate-400 transition hover:text-slate-800 dark:hover:text-slate-200"
        >
          ← Back to {isAdmin ? "Admin Overview" : "dashboard"}
        </button>

        <span className="inline-flex rounded-full bg-cyan-100 px-4 py-1 text-xs font-semibold uppercase tracking-[0.28em] text-cyan-800">
          Integrations
        </span>
        <h1 className="mt-4 text-2xl font-black tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
          Connect Gmail
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-slate-600 dark:text-slate-300">
          {isAdmin
            ? "Scan your inbox for job postings, alerts, and updates. Read-only access; tokens are never exposed."
            : "Discover job & internship opportunities from LinkedIn, Indeed, Unstop, Internshala, recruiters, and placement cells alongside interview & assessment updates."}
        </p>

        <div className="mt-8 rounded-[28px] border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-sm sm:p-8">
          {isChecking ? (
            <div className="h-10 w-48 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
          ) : connected ? (
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
                  <span className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                    Gmail connected
                  </span>
                </div>
                {lastSyncAt && (
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Last synced {new Date(lastSyncAt).toLocaleString()}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => syncGmail({ forceRescan: false })}
                  disabled={isScanning}
                  className="rounded-2xl bg-slate-950 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60 dark:bg-cyan-600 dark:hover:bg-cyan-500"
                >
                  {isScanning ? "Syncing Gmail..." : "Scan inbox"}
                </button>
                <button
                  onClick={() => syncGmail({ forceRescan: true })}
                  disabled={isScanning}
                  className="rounded-2xl border border-slate-200 dark:border-slate-700 px-3.5 py-2.5 text-sm font-semibold text-slate-700 dark:text-slate-200 transition hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60"
                >
                  Full 30d Rescan
                </button>
                <button
                  onClick={disconnectGmail}
                  className="rounded-2xl border border-slate-200 dark:border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-700 dark:text-slate-200 transition hover:border-slate-300"
                >
                  Disconnect
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Not connected yet. You'll be asked to sign in with Google and
                approve read-only inbox access.
              </p>
              <button
                onClick={connectGmail}
                className="rounded-2xl bg-slate-950 px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-800"
              >
                Connect Gmail
              </button>
            </div>
          )}

          {(scanStats || syncMessage) && connected && (
            <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 text-xs dark:border-slate-800 dark:bg-slate-800/40">
              {syncMessage && (
                <p className="font-semibold text-slate-800 dark:text-slate-100">{syncMessage}</p>
              )}
              {scanStats && (
                <div className="mt-2 flex flex-wrap gap-3 text-slate-600 dark:text-slate-300">
                  <span>Emails scanned: <strong>{scanStats.emailsScanned ?? scanStats.scanned ?? 0}</strong></span>
                  <span>Relevant emails: <strong>{scanStats.relevantEmailsFound ?? scanStats.relevant ?? 0}</strong></span>
                  <span>New opportunities: <strong>{scanStats.newOpportunitiesCount ?? 0}</strong></span>
                  <span>App updates: <strong>{scanStats.applicationUpdatesCount ?? 0}</strong></span>
                  <span>Duplicates skipped: <strong>{scanStats.duplicatesSkipped ?? 0}</strong></span>
                  {(scanStats.failedToParseCount ?? 0) > 0 && (
                    <span className="text-amber-700 dark:text-amber-300">
                      Unreadable/failed: <strong>{scanStats.failedToParseCount}</strong>
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Discovered Job & Internship Opportunities */}
        {opportunities.length > 0 && (
          <section aria-label="Discovered job opportunities" className="mt-8 space-y-3">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Discovered Job Opportunities ({opportunities.length})
            </h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {opportunities.map((opp) => {
                const extUrl = safeWebUrl(opp.applyUrl || opp.originalUrl);
                const deadline = formatDeadlineShort(opp.applicationDeadline);
                const sub = [opp.location, opp.workArrangement, opp.employmentType]
                  .filter((v, idx, arr) => v && arr.findIndex((x) => String(x).toLowerCase() === String(v).toLowerCase()) === idx)
                  .join(" · ");
                return (
                  <article
                    key={opp.id}
                    className="flex min-w-0 flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="wrap-break-word text-sm font-bold text-slate-900 dark:text-slate-100">
                            {opp.title}
                          </h3>
                          <p className="truncate text-xs font-semibold text-slate-600 dark:text-slate-300">
                            {opp.company}
                          </p>
                          {sub && (
                            <p className="truncate text-xs text-slate-500 dark:text-slate-400">{sub}</p>
                          )}
                        </div>
                        {opp.sourceName && (
                          <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            {opp.sourceName}
                          </span>
                        )}
                      </div>

                      {opp.compensation && (
                        <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                          {opp.compensation}
                        </p>
                      )}

                      {Array.isArray(opp.skills) && opp.skills.length > 0 && (
                        <p className="text-xs text-slate-600 dark:text-slate-300">
                          <span className="font-semibold text-slate-500 dark:text-slate-400">Skills: </span>
                          {opp.skills.slice(0, 3).join(" · ")}
                        </p>
                      )}

                      {deadline && (
                        <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
                          Application deadline: {deadline}
                        </p>
                      )}

                      {!extUrl && (
                        <p className="text-[11px] text-slate-400">
                          No direct application link in email
                        </p>
                      )}
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => openOpportunityDetails(opp)}
                        className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        View Job
                      </button>
                      {extUrl && (
                        <a
                          href={extUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rounded-xl bg-slate-950 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-cyan-600 dark:hover:bg-cyan-500"
                        >
                          Apply Now ↗
                        </a>
                      )}
                      {opp.status === "new" ? (
                        <button
                          type="button"
                          onClick={() => handleSaveOpportunity(opp)}
                          disabled={oppActionId === `save-${opp.id}`}
                          className="rounded-xl border border-cyan-200 bg-cyan-50 px-2.5 py-1.5 text-xs font-semibold text-cyan-800 hover:bg-cyan-100 disabled:opacity-60 dark:border-cyan-900 dark:bg-cyan-950/50 dark:text-cyan-300"
                        >
                          Save Job
                        </button>
                      ) : (
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                          {opp.status === "applied" ? "Tracked" : "Saved"}
                        </span>
                      )}
                      {!isAdmin && opp.status !== "applied" && (
                        <button
                          type="button"
                          onClick={() => handleTrackOpportunity(opp)}
                          disabled={oppActionId === `track-${opp.id}`}
                          className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-slate-200"
                        >
                          Track
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDismissOpportunity(opp)}
                        disabled={oppActionId === `dismiss-${opp.id}`}
                        className="ml-auto text-xs font-semibold text-slate-400 hover:text-rose-600"
                      >
                        Dismiss
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {/* Application Status Updates */}
        {results && results.length > 0 && (
          <section aria-label="Application status updates" className="mt-8 space-y-3">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Application Status Updates ({results.length})
            </h2>

            {results.map((item) => {
              const linkUrl = safeWebUrl(item.applyUrl || item.originalUrl);
              return (
                <div
                  key={item.id}
                  className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-sm"
                >
                  <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {item.subject || "(no subject)"}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                        {item.from}
                      </p>
                      <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
                        Detected:{" "}
                        <span className="font-semibold">
                          {item.parsed.company || "—"}
                        </span>{" "}
                        · {item.parsed.role || "—"} ·{" "}
                        <span className="font-semibold">{item.parsed.status}</span>
                        {item.parsed.interviewDate && ` · ${item.parsed.interviewDate}`}
                        {item.parsed.contactEmail && ` · ${item.parsed.contactEmail}`}
                      </p>
                      {linkUrl && (
                        <a
                          href={linkUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 inline-block text-xs font-semibold text-cyan-700 hover:underline dark:text-cyan-400"
                        >
                          Open link from email ↗
                        </a>
                      )}
                    </div>

                    <button
                      onClick={() => addToPipeline(item)}
                      disabled={savingId === item.id}
                      className="shrink-0 rounded-xl bg-slate-950 px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60"
                    >
                      {savingId === item.id ? "Adding..." : isAdmin ? "Publish globally" : "Add to pipeline"}
                    </button>
                  </div>
                </div>
              );
            })}
          </section>
        )}
      </div>

      <JobDetailModal
        jobId={selectedJobId}
        initialOpportunity={previewOpp}
        onClose={() => {
          setSelectedJobId(null);
          setPreviewOpp(null);
        }}
        onUpdated={loadPersistedOpportunities}
      />
    </AppShell>
  );
}

export default Integrations;
