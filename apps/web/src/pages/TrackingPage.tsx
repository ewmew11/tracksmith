import { type Tracking, useApi } from "../api.ts";
import { Progress } from "../components/Progress.tsx";
import { Timeline } from "../components/Timeline.tsx";
import { countryName, etaRange, eventTime } from "../format.ts";
import { Link } from "../router.tsx";

const CONFIDENCE: Record<string, string> = {
  high: "",
  medium: "Estimate based on typical transit times for this route.",
  low: "Rough estimate; this shipment is not following the usual pattern.",
};

function Headline({ t }: { t: Tracking }) {
  if (t.status === "delivered" && t.deliveredAt) {
    const ev = t.events.find((e) => e.status === "delivered");
    const when = ev ? eventTime(ev.occurredAt, ev.utcOffsetMinutes) : null;
    return (
      <p className="headline-sub">
        {when ? `${when.day}, ${when.time}` : "Delivered"}
        {ev?.city ? ` in ${ev.city}` : ""}
      </p>
    );
  }
  const range = etaRange(t.eta.earliest, t.eta.latest);
  if (range) {
    return (
      <div>
        <p className="headline-sub">
          Expected <strong>{range}</strong>
        </p>
        {CONFIDENCE[t.eta.confidence] && <p className="hint">{CONFIDENCE[t.eta.confidence]}</p>}
      </div>
    );
  }
  return t.eta.basis ? <p className="headline-sub">{t.eta.basis}</p> : null;
}

export function TrackingPage({ trackingNumber }: { trackingNumber: string }) {
  const { data, error, loading } = useApi<Tracking>(
    `/api/track/${encodeURIComponent(trackingNumber)}`,
    60_000,
  );

  return (
    <main className="public">
      <header className="public-header">
        <Link to="/" className="wordmark">
          Tracksmith
        </Link>
      </header>

      {loading && !data && (
        <p className="state" aria-live="polite">
          Looking up {trackingNumber}…
        </p>
      )}
      {error && (
        <section className="state" role="alert">
          <h1>{error.status === 404 ? "We can't find that shipment" : "Something went wrong"}</h1>
          <p>
            {error.status === 404
              ? `No shipment with tracking number ${trackingNumber}. Check the number and try again; new shipments can take a few hours to appear.`
              : "Please try again in a moment."}
          </p>
          <Link to="/" className="button">
            Search again
          </Link>
        </section>
      )}

      {data && (
        <article className="tracking" aria-labelledby="status-heading">
          <div className="tracking-meta">
            <span className="mono tracking-number">{data.trackingNumber}</span>
            <span className="dot-sep" aria-hidden="true" />
            <span>{data.carrier.name}</span>
          </div>
          <h1 id="status-heading" className="headline" data-status={data.status ?? "none"}>
            {data.statusLabel}
          </h1>
          <Headline t={data} />
          {(data.status === "exception" || data.status === "customs_hold") && (
            <p className="notice" data-status={data.status}>
              {data.events.find((e) => e.status === data.status)?.description ??
                "The carrier has reported a problem."}
            </p>
          )}
          <Progress status={data.status} />
          <p className="route">
            {countryName(data.origin)} <span aria-hidden="true">→</span>
            <span className="visually-hidden">to</span> {countryName(data.destination)}
          </p>
          <h2 className="section-title">History</h2>
          {data.events.length === 0 ? (
            <p className="hint">The carrier has not reported any scans yet.</p>
          ) : (
            <Timeline events={data.events} />
          )}
          <p className="footnote">Times are local to where each scan happened.</p>
        </article>
      )}
    </main>
  );
}
