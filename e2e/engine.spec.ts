import { expect, test } from "@playwright/test";

/**
 * Engine diagnostics run against the native bridge — the same code path the
 * shipping app uses. Asserts the readiness chip, badges and the diagnostics
 * description without any WASM-specific machinery.
 */
test("native engine check reports capabilities", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /Settings/i }).click();
  await expect(page.getByRole("button", { name: /run engine check/i })).toBeVisible();
  await page.getByRole("button", { name: /run engine check/i }).click();
  await expect(page.getByText("Core loaded")).toBeVisible({ timeout: 60_000 });

  const summary = page.locator("section[aria-labelledby='engine-check']");
  await expect(summary).toContainText(/Multi-threaded|Single-threaded/);
  await expect(summary).toContainText(/H\.264 (available|missing)/);
  await expect(summary).toContainText(/H\.265 (available|missing)/);
  await expect(summary).toContainText(/VP9 (available|missing)/);

  console.log("ENGINE SUMMARY:", (await summary.innerText()).replace(/\n/g, " | "));
});
