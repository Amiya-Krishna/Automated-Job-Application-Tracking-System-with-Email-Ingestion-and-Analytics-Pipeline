import { useEffect, useState } from "react";
import api from "../api";
import AppShell from "../components/AppShell";
import toast from "react-hot-toast";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell,
  PieChart,
  Pie,
} from "recharts";

const FUNNEL_COLORS = ["#64748b", "#0891b2", "#3b82f6", "#10b981"];
const OUTCOME_COLORS = ["#3b82f6", "#10b981", "#f43f5e"];

function Analytics() {
  const [range, setRange] = useState(30);
  const [summary, setSummary] = useState(null);
  const [funnel, setFunnel] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 420 : false,
  );

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onResize = () => setIsNarrow(window.innerWidth < 420);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const load = async (rangeDays) => {
    setIsLoading(true);
    setError("");
    try {
      const [summaryRes, funnelRes] = await Promise.all([
        api.get(`/analytics?range=${rangeDays}`),
        api.get(`/analytics/funnel`),
      ]);
      setSummary(summaryRes.data?.data || null);
      setFunnel(funnelRes.data?.data || null);
    } catch (err) {
      console.error(err);
      setError(err.response?.data?.message || "Failed to load analytics");
      toast.error("Failed to load analytics");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    load(range);
  }, [range]);

  const funnelData = funnel
    ? [
        { name: "Matched", value: Number(funnel.matched) || 0 },
        { name: "Applied", value: Number(funnel.applied) || 0 },
        { name: "Interview", value: Number(funnel.interview) || 0 },
        { name: "Offer", value: Number(funnel.offer) || 0 },
      ]
    : [];

  const conversion = summary?.conversionRate || {};
  const counts = summary?.counts || {};
  const interviewsCount = Number(counts.interviews) || 0;
  const offersCount = Number(counts.offers) || 0;
  const responsesCount = Number(counts.responses) || 0;
  const otherOutcomeCount = Math.max(0, responsesCount - interviewsCount - offersCount);

  const outcomeData = [
    { name: "Interview", value: interviewsCount, color: OUTCOME_COLORS[0] },
    { name: "Offer", value: offersCount, color: OUTCOME_COLORS[1] },
    { name: "Rejected / Other", value: otherOutcomeCount, color: OUTCOME_COLORS[2] },
  ].filter((d) => d.value > 0);

  return (
    <AppShell>
      <div className="mx-auto w-full max-w-7xl px-3.5 py-6 sm:px-6 sm:py-8 lg:px-8">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div className="min-w-0">
            <span className="inline-flex rounded-full bg-cyan-100 px-3.5 py-1 text-xs font-semibold uppercase tracking-[0.24em] text-cyan-800 dark:bg-cyan-950 dark:text-cyan-300">
              Engine
            </span>
            <h1 className="mt-2.5 text-2xl font-black tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
              Analytics
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              How your jobs move through matching, applying, and
              outcomes — computed live from the engine tables.
            </p>
          </div>

          <select
            aria-label="Analytics time range"
            value={range}
            onChange={(e) => setRange(Number(e.target.value))}
            className="min-h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 outline-none focus:border-cyan-500 focus:ring-4 focus:ring-cyan-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 sm:w-fit"
          >
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => load(range)}
              className="rounded-xl border border-rose-300 bg-white px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-200"
            >
              Retry
            </button>
          </div>
        )}

        {/* SUMMARY KPI CARDS */}
        <div className="mt-6 grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 sm:grid-cols-3 sm:gap-4 lg:grid-cols-5">
          <StatCard
            title="Total applications"
            value={summary?.totalApplications ?? "—"}
            loading={isLoading}
          />
          <StatCard
            title="Response rate"
            value={summary?.responseRatePct != null ? `${summary.responseRatePct}%` : "—"}
            loading={isLoading}
            accent="text-cyan-600 dark:text-cyan-400"
          />
          <StatCard
            title="Avg. response time"
            hint={summary?.averageResponseTimeHours == null ? "Not tracked" : undefined}
            value={
              summary?.averageResponseTimeHours != null
                ? `${summary.averageResponseTimeHours}h`
                : "—"
            }
            loading={isLoading}
          />
          <StatCard
            title="Interviews"
            value={counts.interviews ?? "—"}
            loading={isLoading}
            accent="text-blue-600 dark:text-blue-400"
          />
          <StatCard
            title="Offers"
            value={counts.offers ?? "—"}
            loading={isLoading}
            accent="text-emerald-600 dark:text-emerald-400"
          />
        </div>

        <div className="mt-6 grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-12">
          {/* CONVERSION */}
          <section className="min-w-0 overflow-hidden rounded-3xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 sm:rounded-[28px] sm:p-6 lg:col-span-5">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Conversion</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Share of applications currently at each stage.
            </p>

            <div className="mt-5 space-y-4">
              <ConversionBar
                label="Applied → Interview"
                pct={conversion.appliedToInterviewPct}
              />
              <ConversionBar
                label="Interview → Offer"
                pct={conversion.interviewToOfferPct}
              />
              <ConversionBar
                label="Applied → Offer"
                pct={conversion.appliedToOfferPct}
                color="bg-emerald-500"
              />
            </div>

            {outcomeData.length > 0 && (
              <div className="mt-6 border-t border-slate-100 pt-5 dark:border-slate-800">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Outcome Breakdown</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {responsesCount} application{responsesCount === 1 ? "" : "s"} with a recorded outcome
                </p>
                <div className="mt-3 h-48 w-full min-w-0 sm:h-52">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <PieChart>
                      <Pie
                        data={outcomeData}
                        dataKey="value"
                        nameKey="name"
                        innerRadius={isNarrow ? 34 : 42}
                        outerRadius={isNarrow ? 58 : 68}
                        paddingAngle={3}
                      >
                        {outcomeData.map((entry) => (
                          <Cell key={entry.name} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        wrapperStyle={{ maxWidth: "calc(100vw - 40px)", zIndex: 20 }}
                        contentStyle={{
                          borderRadius: "12px",
                          borderColor: "#cbd5e1",
                          fontSize: "12px",
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
                  {outcomeData.map((entry) => (
                    <span key={entry.name} className="inline-flex items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: entry.color }}
                        aria-hidden="true"
                      />
                      <span>
                        {entry.name}: {entry.value}
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* FUNNEL */}
          <section className="min-w-0 overflow-hidden rounded-3xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 sm:rounded-[28px] sm:p-6 lg:col-span-7">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Funnel</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Matched → applied → interview → offer.
            </p>

            <div className="mt-4 h-56 w-full min-w-0 text-slate-500 dark:text-slate-400 sm:h-64 md:h-72">
              {isLoading ? (
                <div className="h-full animate-pulse rounded-2xl bg-slate-100 dark:bg-slate-800" />
              ) : funnelData.every((d) => d.value === 0) ? (
                <div className="flex h-full items-center justify-center px-4 text-center text-sm text-slate-400 dark:text-slate-500">
                  No engine activity yet
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <BarChart
                    data={funnelData}
                    layout="vertical"
                    margin={{ top: 8, right: 16, left: 0, bottom: 8 }}
                  >
                    <XAxis
                      type="number"
                      allowDecimals={false}
                      tickLine={false}
                      axisLine={false}
                      tick={{ fontSize: 11, fill: "currentColor" }}
                    />
                    <YAxis
                      type="category"
                      dataKey="name"
                      width={isNarrow ? 66 : 78}
                      tickLine={false}
                      axisLine={false}
                      // currentColor + the wrapping div's text-slate-500
                      // dark:text-slate-400 (above) is how Recharts SVG
                      // text picks up Tailwind's dark: variant.
                      tick={{ fontSize: isNarrow ? 11 : 12, fill: "currentColor" }}
                    />
                    <Tooltip
                      cursor={{ fill: "rgba(148,163,184,0.1)" }}
                      wrapperStyle={{ maxWidth: "calc(100vw - 40px)", zIndex: 20 }}
                      contentStyle={{
                        borderRadius: "12px",
                        borderColor: "#cbd5e1",
                        fontSize: "12px",
                      }}
                    />
                    <Bar dataKey="value" radius={[0, 8, 8, 0]} barSize={isNarrow ? 18 : 22}>
                      {funnelData.map((entry, i) => (
                        <Cell key={entry.name} fill={FUNNEL_COLORS[i % FUNNEL_COLORS.length]} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>

            {!isLoading && funnel && (
              <div className="mt-4 grid grid-cols-2 gap-2 border-t border-slate-100 pt-4 dark:border-slate-800 sm:grid-cols-4">
                {funnelData.map((entry, i) => (
                  <div
                    key={entry.name}
                    className="flex min-w-0 items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800/60"
                  >
                    <span className="flex min-w-0 items-center gap-1.5 truncate font-semibold text-slate-600 dark:text-slate-300">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: FUNNEL_COLORS[i % FUNNEL_COLORS.length] }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{entry.name}</span>
                    </span>
                    <span className="shrink-0 font-bold text-slate-900 dark:text-slate-100">
                      {entry.value}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </AppShell>
  );
}

function StatCard({ title, hint, value, accent = "text-slate-900 dark:text-slate-100", loading }) {
  return (
    <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 sm:p-5">
      <p className="wrap-break-word text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {title}
      </p>
      {loading ? (
        <div className="mt-2 h-7 w-14 animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
      ) : (
        <p className={`mt-2 truncate text-2xl font-black sm:text-3xl ${accent}`}>{value}</p>
      )}
      {hint && <p className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500">{hint}</p>}
    </div>
  );
}

function ConversionBar({ label, pct, color = "bg-cyan-500" }) {
  const value = pct != null ? Number(pct) : 0;
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="min-w-0 truncate font-semibold text-slate-700 dark:text-slate-200">
          {label}
        </span>
        <span className="shrink-0 font-bold text-slate-900 dark:text-slate-100">
          {pct != null ? `${pct}%` : "—"}
        </span>
      </div>
      <div className="mt-1.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
        <div
          className={`h-full rounded-full ${color}`}
          style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
        />
      </div>
    </div>
  );
}

export default Analytics;
