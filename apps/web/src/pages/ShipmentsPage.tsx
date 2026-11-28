import { STATUS_LABEL, STATUSES, type Status } from "@tracksmith/core";
import { useState } from "react";
import { type ShipmentRow, type Summary, useApi } from "../api.ts";
import { StatusBadge } from "../components/StatusBadge.tsx";
import { etaRange, relative } from "../format.ts";
import { Link, navigate, useLocation } from "../router.tsx";
import { ErrorState, OpsLayout } from "./OpsLayout.tsx";

const PAGE = 50;

export function ShipmentTable({
  rows,
  showReason = false,
}: {
  rows: ShipmentRow[];
  showReason?: boolean;
}) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Tracking number</th>
            <th scope="col">Reference</th>
            <th scope="col">Carrier</th>
            <th scope="col">Route</th>
            <th scope="col">Status</th>
            {showReason && <th scope="col">Why</th>}
            <th scope="col">Last event</th>
            <th scope="col">ETA</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id}>
              <td>
                <Link to={`/ops/shipments/${s.id}`} className="mono">
                  {s.trackingNumber}
                </Link>
              </td>
              <td className="muted">{s.reference ?? "–"}</td>
              <td>{s.carrierName.replace(" (mock)", "")}</td>
              <td className="mono muted">
                {s.origin} → {s.destination}
              </td>
              <td>
                <StatusBadge status={s.status} />
              </td>
              {showReason && <td>{REASONS[s.reason ?? "stale"]}</td>}
              <td className="muted nowrap">{relative(s.lastEventAt)}</td>
              <td className="nowrap">
                {etaRange(s.eta.earliest, s.eta.latest) ?? <span className="muted">–</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <p className="empty">No shipments match.</p>}
    </div>
  );
}

const REASONS: Record<NonNullable<ShipmentRow["reason"]>, string> = {
  exception: "Carrier exception",
  customs_hold: "Held at customs",
  poll_failing: "Polling failing",
  stale: "No scans for 4+ days",
};

export function ShipmentsPage() {
  const { search } = useLocation();
  const status = search.get("status") as Status | null;
  const q = search.get("q") ?? "";
  const offset = Number(search.get("offset") ?? 0) || 0;
  const [draft, setDraft] = useState(q);

  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (q) params.set("q", q);
  params.set("limit", String(PAGE));
  params.set("offset", String(offset));
  const list = useApi<{ total: number; items: ShipmentRow[] }>(
    `/api/ops/shipments?${params}`,
    10_000,
  );
  const summary = useApi<Summary>("/api/ops/summary", 10_000);

  const go = (next: { status?: string | null; q?: string; offset?: number }) => {
    const p = new URLSearchParams();
    const st = next.status === undefined ? status : next.status;
    const qq = next.q ?? q;
    if (st) p.set("status", st);
    if (qq) p.set("q", qq);
    if (next.offset) p.set("offset", String(next.offset));
    navigate(`/ops${p.size ? `?${p}` : ""}`, { replace: true });
  };

  const total = summary.data
    ? Object.values(summary.data.shipments).reduce((a, b) => a + b, 0)
    : null;

  return (
    <OpsLayout title="Shipments">
      <div className="toolbar">
        <fieldset className="chips" aria-label="Filter by status">
          <button
            type="button"
            className="chip"
            aria-pressed={!status}
            onClick={() => go({ status: null, offset: 0 })}
          >
            All {total !== null && <span className="chip-count">{total}</span>}
          </button>
          {STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              className="chip"
              data-status={s}
              aria-pressed={status === s}
              onClick={() => go({ status: s, offset: 0 })}
            >
              {STATUS_LABEL[s]}
              <span className="chip-count">{summary.data?.shipments[s] ?? 0}</span>
            </button>
          ))}
        </fieldset>
        <search>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              go({ q: draft.trim(), offset: 0 });
            }}
          >
            <label htmlFor="q" className="visually-hidden">
              Search tracking number or reference
            </label>
            <input
              id="q"
              className="input"
              placeholder="Tracking number or reference"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </form>
        </search>
      </div>
      <ErrorState error={list.error} />
      {list.data && (
        <>
          <ShipmentTable rows={list.data.items} />
          <nav className="pager" aria-label="Pagination">
            <span className="muted">
              {list.data.total === 0
                ? "0 shipments"
                : `${offset + 1}–${Math.min(offset + PAGE, list.data.total)} of ${list.data.total}`}
            </span>
            <button
              type="button"
              className="button"
              disabled={offset === 0}
              onClick={() => go({ offset: Math.max(0, offset - PAGE) })}
            >
              Previous
            </button>
            <button
              type="button"
              className="button"
              disabled={offset + PAGE >= list.data.total}
              onClick={() => go({ offset: offset + PAGE })}
            >
              Next
            </button>
          </nav>
        </>
      )}
    </OpsLayout>
  );
}

export function ExceptionsPage() {
  const res = useApi<{ staleDays: number; items: ShipmentRow[] }>("/api/ops/exceptions", 10_000);
  return (
    <OpsLayout title="Exceptions">
      <p className="lede">
        Shipments with a carrier exception, a customs hold, repeated polling failures, or no scan
        for {res.data?.staleDays ?? 4}+ days. Oldest activity first.
      </p>
      <ErrorState error={res.error} />
      {res.data && <ShipmentTable rows={res.data.items} showReason />}
    </OpsLayout>
  );
}
