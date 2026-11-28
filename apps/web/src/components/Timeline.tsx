import type { TrackingEvent } from "../api.ts";
import { countryName, eventTime } from "../format.ts";

/**
 * Vertical timeline, newest first, grouped by the local calendar day of
 * each scan. Times are shown in the scan location's own offset.
 */
export function Timeline({ events }: { events: TrackingEvent[] }) {
  const groups: Array<{
    key: string;
    day: string;
    items: Array<TrackingEvent & { t: ReturnType<typeof eventTime> }>;
  }> = [];
  for (const e of events) {
    const t = eventTime(e.occurredAt, e.utcOffsetMinutes);
    const last = groups.at(-1);
    if (last && last.key === t.dayKey) last.items.push({ ...e, t });
    else groups.push({ key: t.dayKey, day: t.day, items: [{ ...e, t }] });
  }

  return (
    <ol className="timeline" aria-label="Tracking history, newest first">
      {groups.map((g, gi) => (
        <li key={g.key} className="timeline-day">
          <h3 className="timeline-date">{g.day}</h3>
          <ol>
            {g.items.map((e, i) => {
              const latest = gi === 0 && i === 0;
              const place = [e.city, countryName(e.country)].filter(Boolean).join(", ");
              return (
                <li
                  key={`${e.occurredAt}|${e.description}|${e.city}`}
                  className="timeline-item"
                  data-latest={latest || undefined}
                  data-status={e.status ?? "none"}
                >
                  <span className="timeline-marker" aria-hidden="true" />
                  <div className="timeline-time">
                    <time dateTime={e.occurredAt}>{e.t.time}</time>
                    <span className="timeline-zone">{e.t.zone}</span>
                  </div>
                  <div className="timeline-body">
                    <p className="timeline-desc">{e.description}</p>
                    {place && <p className="timeline-place">{place}</p>}
                  </div>
                </li>
              );
            })}
          </ol>
        </li>
      ))}
    </ol>
  );
}
