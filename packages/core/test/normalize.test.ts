import { describe, expect, test } from "bun:test";
import {
  type AndamanNotification,
  type KestrelTrackResponse,
  mapStatus,
  mergeEvents,
  normalize,
  summarize,
} from "../src/index.ts";
import { fixtureJson, fixtureText } from "./helpers.ts";

describe("Andaman Parcel (push, ISO with offset, event ids)", () => {
  const first = normalize("andaman", fixtureJson<AndamanNotification>("andaman/push-1.json"));
  const second = normalize("andaman", fixtureJson<AndamanNotification>("andaman/push-2.json"));

  test("maps codes onto canonical statuses", () => {
    expect(first.map((e) => e.status)).toEqual(["label_created", "picked_up", "in_transit"]);
    expect(mapStatus("andaman", "CUS-H")).toBe("customs_hold");
    expect(mapStatus("andaman", "RTS")).toBe("returned");
    expect(mapStatus("andaman", "XYZ")).toBeNull();
  });

  test("converts offsets to UTC and keeps the local offset", () => {
    const dep = first[2];
    expect(dep?.occurredAt).toBe("2026-03-02T17:55:00.000Z");
    expect(dep?.utcOffsetMinutes).toBe(420);
    const dlv = second.find((e) => e.rawCode === "DLV");
    expect(dlv?.occurredAt).toBe("2026-03-06T02:42:00.000Z");
    expect(dlv?.utcOffsetMinutes).toBe(540);
  });

  test("resent events share a key and are dropped on merge", () => {
    const merged = mergeEvents(first, second);
    expect(merged.added.map((e) => e.rawCode)).not.toContain("DEP");
    expect(merged.events).toHaveLength(9);
  });

  test("out-of-order delivery event still yields a correct history", () => {
    const { events } = mergeEvents(first, second);
    expect(events.map((e) => e.rawCode)).toEqual([
      "MAN",
      "ACP",
      "DEP",
      "ARR",
      "CUS-H",
      "CUS-R",
      "TRF",
      "OFD",
      "DLV",
    ]);
    const s = summarize(events);
    expect(s.status).toBe("delivered");
    expect(s.deliveredAt).toBe("2026-03-06T02:42:00.000Z");
    expect(s.pickedUpAt).toBe("2026-03-02T09:40:00.000Z");
  });

  test("failed attempts then return", () => {
    const events = normalize(
      "andaman",
      fixtureJson<AndamanNotification>("andaman/push-returned.json"),
    );
    expect(events.filter((e) => e.status === "exception")).toHaveLength(2);
    expect(summarize(events).status).toBe("returned");
  });

  test("rejects timestamps without an offset", () => {
    const bad: AndamanNotification = {
      notification_id: "n",
      sent_at: "",
      parcels: [
        {
          awb: "X",
          events: [
            { event_id: "e", code: "MAN", ts: "2026-03-02T10:15:00", facility: null, remark: "" },
          ],
        },
      ],
    };
    expect(() => normalize("andaman", bad)).toThrow(/without offset/);
  });
});

describe("Kestrel Freight (poll, local wall time, ISO3 countries)", () => {
  const us = normalize("kestrel", fixtureJson<KestrelTrackResponse>("kestrel/track-us.json"));
  const de = normalize(
    "kestrel",
    fixtureJson<KestrelTrackResponse>("kestrel/track-de-customs.json"),
  );

  test("maps two-level codes", () => {
    expect(us.map((e) => e.status)).toEqual([
      "label_created",
      "picked_up",
      "in_transit",
      "in_transit",
      "in_transit",
      "in_transit",
      "in_transit",
      "out_for_delivery",
      "delivered",
    ]);
    expect(mapStatus("kestrel", "CLEARANCE/HELD")).toBe("customs_hold");
    expect(mapStatus("kestrel", "ISSUE/ANYTHING")).toBe("exception");
    expect(mapStatus("kestrel", "CLEARANCE/UNKNOWN")).toBeNull();
  });

  test("interprets local time in the scan location's zone", () => {
    const bkk = us[0];
    expect(bkk?.occurredAt).toBe("2026-03-04T04:02:00.000Z");
    expect(bkk?.timeZone).toBe("Asia/Bangkok");
    expect(bkk?.location.country).toBe("TH");
  });

  test("handles the US DST switch between two scans at the same gateway", () => {
    // 2026-03-08 01:30 PST (-08:00) and 03:10 PDT (-07:00): 40 real minutes apart.
    const cleared = us[4];
    const departed = us[5];
    expect(cleared?.occurredAt).toBe("2026-03-08T09:30:00.000Z");
    expect(cleared?.utcOffsetMinutes).toBe(-480);
    expect(departed?.occurredAt).toBe("2026-03-08T10:10:00.000Z");
    expect(departed?.utcOffsetMinutes).toBe(-420);
  });

  test("flags a guessed zone for an unknown city in a multi-zone country", () => {
    const last = us.at(-1);
    expect(last?.timeZone).toBe("America/Chicago");
    expect(last?.timeZoneGuessed).toBe(true);
    expect(us[0]?.timeZoneGuessed).toBe(false);
  });

  test("unknown codes are kept but do not move the status; duplicates collapse", () => {
    const advisory = de.find((e) => e.rawCode === "ADVISORY/WEATHER");
    expect(advisory?.status).toBeNull();
    const { events } = mergeEvents([], de);
    expect(events).toHaveLength(6);
    const s = summarize(events);
    expect(s.status).toBe("customs_hold");
    expect(s.holdSince).toBe("2026-03-11T09:25:00.000Z");
    expect(s.unmappedCount).toBe(1);
  });

  test("error-only responses yield no events", () => {
    expect(normalize("kestrel", fixtureJson("kestrel/track-not-found.json"))).toEqual([]);
  });
});

describe("Meridian Post (poll, pipe-delimited text, newest first)", () => {
  const jp = normalize("meridian", fixtureText("meridian/trace-jp.txt"));
  const au = normalize("meridian", fixtureText("meridian/trace-au.txt"));

  test("parses lines and applies explicit offsets", () => {
    expect(jp[0]?.trackingNumber).toBe("MP204417785TH");
    expect(jp[0]?.occurredAt).toBe("2026-03-09T05:12:00.000Z");
    expect(jp[0]?.location).toEqual({ city: "Osaka", country: "JP" });
    expect(jp[0]?.description).toBe("Delivered To Addressee");
  });

  test("duplicate lines collapse and the trace sorts oldest first", () => {
    const { events } = mergeEvents([], jp);
    expect(events).toHaveLength(6);
    expect(events.map((e) => e.status)).toEqual([
      "label_created",
      "picked_up",
      "in_transit",
      "in_transit",
      "out_for_delivery",
      "delivered",
    ]);
  });

  test("customs hold lines out of order still resolve, ending in exception", () => {
    const s = summarize(au);
    expect(s.status).toBe("exception");
    expect(au.find((e) => e.rawCode === "CHD")?.occurredAt).toBe("2026-03-14T08:30:00.000Z");
  });

  test("rejects malformed lines", () => {
    expect(() => normalize("meridian", "# ITEM X\n2026|bad")).toThrow(/expected 7 fields/);
    expect(() => normalize("meridian", "20260309|1412|+0900|DLV|X|Y|JP")).toThrow(/before ITEM/);
  });
});
