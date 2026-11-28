import { useState } from "react";
import { type Delivery, type DeliveryDetail, request, useApi } from "../api.ts";
import { relative, shortDateTime } from "../format.ts";
import { navigate, useLocation } from "../router.tsx";
import { ErrorState, OpsLayout } from "./OpsLayout.tsx";

const FILTERS = [
  { value: "", label: "All" },
  { value: "pending", label: "Retrying" },
  { value: "in_flight", label: "In flight" },
  { value: "succeeded", label: "Succeeded" },
  { value: "dead", label: "Failed" },
] as const;

const STATUS_TEXT: Record<Delivery["status"], string> = {
  pending: "Retrying",
  in_flight: "In flight",
  succeeded: "Succeeded",
  dead: "Failed",
};

function DeliveryRow({ d, onReplayed }: { d: Delivery; onReplayed: () => void }) {
  const [open, setOpen] = useState(false);
  const detail = useApi<DeliveryDetail>(
    open ? `/api/ops/deliveries/${d.id}` : null,
    open ? 5000 : 0,
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const canReplay = d.status === "succeeded" || d.status === "dead";
  const pending = d.status === "pending" && d.attempts > 0;

  const replay = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await request<{ id: number }>(`/api/ops/deliveries/${d.id}/replay`, {
        method: "POST",
      });
      setMessage(`Queued as delivery #${res.id}`);
      onReplayed();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Replay failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <tr>
        <td>
          <button
            type="button"
            className="disclosure mono"
            aria-expanded={open}
            aria-controls={`delivery-${d.id}`}
            onClick={() => setOpen((o) => !o)}
          >
            #{d.id}
          </button>
          {d.replayOf && <span className="muted small"> replay of #{d.replayOf}</span>}
        </td>
        <td className="mono small">{d.eventId}</td>
        <td className="mono">{d.trackingNumber ?? "–"}</td>
        <td className="muted truncate" title={d.url}>
          {d.url}
        </td>
        <td>
          <span className="pill" data-delivery={d.status}>
            {pending ? "Retrying" : STATUS_TEXT[d.status]}
          </span>
        </td>
        <td className="num">
          {d.attempts}/{d.maxAttempts}
        </td>
        <td className="mono">{d.lastStatusCode ?? (d.lastError ? "err" : "–")}</td>
        <td className="muted nowrap">
          {d.completedAt
            ? shortDateTime(d.completedAt)
            : d.status === "pending"
              ? `next ${relative(d.nextAttemptAt)}`
              : "–"}
        </td>
        <td>
          <button
            type="button"
            className="button small"
            disabled={!canReplay || busy}
            onClick={replay}
          >
            Replay
          </button>
        </td>
      </tr>
      {message && (
        <tr className="message-row">
          <td colSpan={9} role="status">
            {message}
          </td>
        </tr>
      )}
      {open && (
        <tr className="detail-row" id={`delivery-${d.id}`}>
          <td colSpan={9}>
            {detail.data ? (
              <div className="delivery-detail">
                <div>
                  <h3>Attempts</h3>
                  {detail.data.attempts.length === 0 ? (
                    <p className="muted">Not attempted yet.</p>
                  ) : (
                    <ol className="attempts">
                      {detail.data.attempts.map((a) => (
                        <li
                          key={a.attempt}
                          data-ok={a.statusCode !== null && a.statusCode < 300 ? true : undefined}
                        >
                          <span className="mono">#{a.attempt}</span>
                          <span>{shortDateTime(a.startedAt)}</span>
                          <span className="mono">{a.statusCode ?? "no response"}</span>
                          <span className="muted">{a.durationMs} ms</span>
                          {a.error && <span className="text-danger">{a.error}</span>}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
                <div>
                  <h3>Payload</h3>
                  <pre className="code">{JSON.stringify(detail.data.body, null, 2)}</pre>
                </div>
              </div>
            ) : (
              <p className="muted">Loading…</p>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

export function WebhooksPage() {
  const { search } = useLocation();
  const status = search.get("status") ?? "";
  const list = useApi<{ total: number; items: Delivery[] }>(
    `/api/ops/deliveries?limit=100${status ? `&status=${status}` : ""}`,
    5000,
  );

  return (
    <OpsLayout title="Webhook deliveries">
      <p className="lede">
        Outbound <code>shipment.status_changed</code> events to merchant endpoints. Failed
        deliveries are retried with exponential backoff up to 8 attempts; completed ones can be
        replayed.
      </p>
      <div className="toolbar">
        <fieldset className="chips" aria-label="Filter by delivery status">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              className="chip"
              aria-pressed={status === f.value}
              onClick={() =>
                navigate(f.value ? `/ops/webhooks?status=${f.value}` : "/ops/webhooks", {
                  replace: true,
                })
              }
            >
              {f.label}
            </button>
          ))}
        </fieldset>
      </div>
      <ErrorState error={list.error} />
      {list.data && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Delivery</th>
                <th scope="col">Event</th>
                <th scope="col">Shipment</th>
                <th scope="col">Endpoint</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Attempts
                </th>
                <th scope="col">Last code</th>
                <th scope="col">When</th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((d) => (
                <DeliveryRow key={d.id} d={d} onReplayed={list.reload} />
              ))}
            </tbody>
          </table>
          {list.data.items.length === 0 && <p className="empty">No deliveries.</p>}
        </div>
      )}
    </OpsLayout>
  );
}
