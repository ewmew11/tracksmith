/**
 * Capture README screenshots from a running `bun run dev`.
 * Uses the locally installed Google Chrome (channel "chrome"); set
 * PW_CHROMIUM_PATH to use another Chromium binary instead.
 *
 *   bun run screenshots [trackingNumber]
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const base = process.env.WEB_URL ?? "http://localhost:5310";
const out = fileURLToPath(new URL("../../../docs", import.meta.url));
const tn = process.argv[2] ?? "AP700316760TH";

const browser = await chromium.launch(
  process.env.PW_CHROMIUM_PATH
    ? { executablePath: process.env.PW_CHROMIUM_PATH }
    : { channel: "chrome" },
);
try {
  const mobile = await browser.newPage({
    viewport: { width: 420, height: 900 },
    deviceScaleFactor: 2,
  });
  await mobile.goto(`${base}/t/${tn}`);
  await mobile.getByRole("heading", { level: 1 }).waitFor();
  await mobile.screenshot({ path: join(out, "tracking.png"), fullPage: true });

  const desktop = await browser.newPage({
    viewport: { width: 1360, height: 860 },
    deviceScaleFactor: 2,
  });
  await desktop.goto(`${base}/ops`);
  await desktop.locator("table tbody tr").first().waitFor();
  await desktop.screenshot({ path: join(out, "dashboard.png") });

  await desktop.goto(`${base}/ops/webhooks`);
  await desktop.locator("table tbody tr").first().waitFor();
  await desktop.locator("button.disclosure").first().click();
  await desktop.locator(".delivery-detail").waitFor();
  await desktop.screenshot({ path: join(out, "webhooks.png") });
} finally {
  await browser.close();
}
console.log(`screenshots written to ${out}`);
