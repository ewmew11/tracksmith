import { expect, test } from "@playwright/test";

test("public tracking page shows status and a timeline", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByLabel("Tracking number").fill("ap700316760th");
  await page.getByRole("button", { name: "Track" }).click();
  await expect(page).toHaveURL(/\/t\/AP700316760TH$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(
    page
      .getByRole("list", { name: /Tracking history/ })
      .locator(".timeline-item")
      .first(),
  ).toBeVisible();
  // No horizontal scroll on a phone.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(overflow).toBe(false);
});

test("unknown tracking number shows a helpful error", async ({ page }) => {
  await page.goto("/t/ZZ0000000000");
  await expect(page.getByRole("alert")).toContainText("can't find that shipment");
});

test("ops: filter shipments, open detail, replay a webhook", async ({ page }) => {
  await page.goto("/ops");
  await page.getByRole("button", { name: /^Delivered/ }).click();
  await expect(page).toHaveURL(/status=delivered/);
  const rows = page.locator("table tbody tr");
  await expect(rows.first()).toBeVisible();
  for (const badge of await rows.locator(".badge").allTextContents())
    expect(badge).toContain("Delivered");

  await rows.first().getByRole("link").click();
  await expect(page.getByRole("heading", { name: "Events", exact: false })).toBeVisible();

  await page.getByRole("link", { name: "Webhooks" }).click();
  await page.getByRole("button", { name: "Succeeded" }).click();
  const replay = page.getByRole("button", { name: "Replay" }).first();
  await replay.click();
  await expect(page.getByRole("status").first()).toContainText("Queued as delivery");
});
