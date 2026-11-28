import { type ShipmentDetail, useApi } from "../api.ts";
import { StatusBadge } from "../components/StatusBadge.tsx";
import { countryName, etaRange, eventTime, relative, shortDateTime } from "../format.ts";
import { Link } from "../router.tsx";
import { ErrorState, OpsLayout } from "./OpsLayout.tsx";

export function ShipmentDetailPage({ id }: { id: string }) {
  const { data, error } = useApi<ShipmentDetail>(`/api/ops/shipments/${id}`, 10_000);
  return (
    <OpsLayout
      title={data ? data.trackingNumber : "Shipment"}
      actions={
        data && (
          <Link to={`/t/${data.trackingNumber}`} className="button">
            Public page
          </Link>
        )
      }
    >
      <ErrorState error={error} />
      {data && (
        <>
          <dl className="facts panel">
            <div>
              <dt>Status</dt>
              <dd>
                <StatusBadge status={data.status} />
              </dd>
            </div>
            <div>
              <dt>Carrier</dt>
              <dd>{data.carrierName}</dd>
            </div>
            <div>
              <dt>Merchant</dt>
              <dd>
                {data.merchant}
                {data.reference && <span className="muted"> · {data.reference}</span>}
              </dd>
            </div>
            <div>
              <dt>Route</dt>
              <dd>
                {countryName(data.origin)} → {countryName(data.destination)}
              </dd>
            </div>
            <div>
              <dt>ETA</dt>
              <dd>
                {etaRange(data.eta.earliest, data.eta.latest) ?? "–"}
                {data.eta.confidence !== "none" && (
                  <span className="muted"> ({data.eta.confidence})</span>
                )}
              </dd>
            </div>
            <div>
              <dt>Next poll</dt>
              <dd>
                {data.nextPollAt ? relative(data.nextPollAt) : "not polled"}
                {data.pollFailures > 0 && (
                  <span className="text-danger">
                    {" "}
                    · {data.pollFailures} failures ({data.lastPollError})
                  </span>
                )}
              </dd>
            </div>
          </dl>
          <h2 className="section-title">Events ({data.events.length})</h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Local time</th>
                  <th scope="col">Status</th>
                  <th scope="col">Raw code</th>
                  <th scope="col">Description</th>
                  <th scope="col">Location</th>
                  <th scope="col">Received</th>
                </tr>
              </thead>
              <tbody>
                {data.events.map((e) => {
                  const t = eventTime(e.occurredAt, e.utcOffsetMinutes);
                  return (
                    <tr key={e.key}>
                      <td className="nowrap">
                        {t.day} {t.time}{" "}
                        <span className="muted" title={e.timeZone ?? undefined}>
                          {t.zone}
                          {e.timeZoneGuessed && " (zone guessed)"}
                        </span>
                      </td>
                      <td>
                        {e.status ? (
                          <StatusBadge status={e.status} />
                        ) : (
                          <span className="muted">unmapped</span>
                        )}
                      </td>
                      <td className="mono">{e.rawCode}</td>
                      <td>{e.description}</td>
                      <td className="muted">{[e.city, e.country].filter(Boolean).join(", ")}</td>
                      <td className="muted nowrap">{shortDateTime(e.receivedAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </OpsLayout>
  );
}
