const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

export function countryName(code: string | null): string {
  if (!code) return "";
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

function offsetLabel(minutes: number): string {
  if (minutes === 0) return "UTC";
  const sign = minutes > 0 ? "+" : "-";
  const h = Math.trunc(Math.abs(minutes) / 60);
  const m = Math.abs(minutes) % 60;
  return `GMT${sign}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}

const dayFmt = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const dayYearFmt = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const timeFmt = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

/**
 * Format an event in the local time *of the scan location*, which is what
 * carriers and recipients expect ("arrived 08:20 in Narita"). We shift the
 * instant by the stored offset and format it as UTC.
 */
export function eventTime(iso: string, offsetMinutes: number | null) {
  const t = Date.parse(iso);
  if (offsetMinutes === null) {
    const d = new Date(t);
    return {
      dayKey: d.toDateString(),
      day: d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }),
      time: d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
      zone: "your time",
    };
  }
  const shifted = new Date(t + offsetMinutes * 60_000);
  return {
    dayKey: shifted.toISOString().slice(0, 10),
    day: dayFmt.format(shifted),
    time: timeFmt.format(shifted),
    zone: offsetLabel(offsetMinutes),
  };
}

/** "2026-03-12" -> "Thu 12 Mar" (calendar dates are zone-less). */
export function calendarDate(isoDate: string, withYear = false): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  return (withYear ? dayYearFmt : dayFmt).format(d).replace(",", "");
}

export function etaRange(earliest: string | null, latest: string | null): string | null {
  if (!earliest || !latest) return null;
  if (earliest === latest) return calendarDate(earliest);
  return `${calendarDate(earliest)} – ${calendarDate(latest)}`;
}

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export function relative(iso: string | null, now = Date.now()): string {
  if (!iso) return "never";
  const diff = Date.parse(iso) - now;
  const abs = Math.abs(diff);
  if (abs < 60_000) return rtf.format(Math.round(diff / 1000), "second");
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), "minute");
  if (abs < 86_400_000) return rtf.format(Math.round(diff / 3_600_000), "hour");
  return rtf.format(Math.round(diff / 86_400_000), "day");
}

export function shortDateTime(iso: string | null): string {
  if (!iso) return "–";
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}
