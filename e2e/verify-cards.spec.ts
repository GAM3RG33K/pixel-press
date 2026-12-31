import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });

test("post-encode hero card and quality levels rows render", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Choose videos…" })).toBeVisible();
  await page.keyboard.press("1");
  await page.setInputFiles("#file-input", "/tmp/planreview-sample.mp4");
  await page.getByText("Advanced settings").click({ timeout: 120_000 });
  await expect(page.getByLabel("Plan review", { exact: false })).toBeVisible({ timeout: 120_000 });
  // mp4-only keeps the job to a single variant for a deterministic first row.
  await page.getByLabel(/Your goal/i).fill("convert to mp4");
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: /^Compress (copy|\d copies)$/ }).click();
  // wait for encode to finish and the result inspector to appear
  await expect(page.getByText(/^(Copy saved|\d copies saved)$/)).toBeVisible({ timeout: 180_000 });
  await page.screenshot({ path: "/tmp/card-hero.png", fullPage: false });
  // open More and encode 3 levels
  await page.getByText("More", { exact: true }).click();
  await page.getByRole("button", { name: /Try 3 quality levels/i }).click();
  await expect(page.getByText("recommended", { exact: true })).toBeVisible({ timeout: 180_000 });
  await page.screenshot({ path: "/tmp/card-rows.png", fullPage: true });
});
