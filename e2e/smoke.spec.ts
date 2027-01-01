import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });

test.describe("the press — unified home", () => {
  test("home renders the drop surface with native pickers", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Drop videos or a folder" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Choose videos…" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Choose folder…" })).toBeVisible();
  });

  test("choosing one video opens the Studio inspector", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Choose videos…" }).click();
    await expect(page.getByRole("radiogroup", { name: "Quality" })).toBeVisible();
    await expect(page.getByRole("radio", { name: "Balanced" })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("button", { name: /^Compress (copy|\d copies)$/ })).toBeEnabled();
    await page.getByRole("button", { name: "Back to home" }).click();
    await expect(page.getByRole("heading", { name: "Drop videos or a folder" })).toBeVisible();
  });

  test("hotkey 1 opens the single-file flow, back returns home", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Choose videos…" })).toBeVisible();
    await page.keyboard.press("1");
    await expect(page.getByRole("heading", { name: "Compress a video" })).toBeVisible();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Drop videos or a folder" })).toBeVisible();
  });

  test("hotkey 2 opens the folder shrink flow, back returns home", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Choose videos…" })).toBeVisible();
    await page.keyboard.press("2");
    await expect(page.getByRole("heading", { name: "Compress a folder" })).toBeVisible();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Drop videos or a folder" })).toBeVisible();
  });

  test("choosing a folder lists its videos with estimates", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Choose folder…" }).click();
    await expect(page.getByRole("heading", { name: "Movies" })).toBeVisible();
    const compress = page.getByRole("button", { name: /^Compress \d+ videos?$/ });
    await expect(compress).toBeEnabled();
    const first = page.getByRole("checkbox", { name: /^Include / }).first();
    await first.uncheck();
    await expect(page.getByRole("checkbox", { name: "Select all videos" })).not.toBeChecked();
    await expect(page.getByText(/^\d+ selected/)).toBeVisible();
  });

  test("Smaller quality brings back a video that would only grow at Balanced", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Choose folder…" }).click();
    await page.getByRole("button", { name: "Use Smaller quality" }).click();
    await expect(page.getByRole("radio", { name: /Smaller/ })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: /Include The\.Interview.*AV1/ })).toBeChecked();
    await expect(page.getByRole("button", { name: "Compress 4 videos" })).toBeVisible();
  });

  test("a video that would grow is unchecked, and a copy that grows is not kept", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Choose folder…" }).click();
    await expect(page.getByText("1 video would likely get bigger")).toBeVisible();
    await expect(page.getByText(/Already compressed with AV1/)).toBeVisible();
    const av1 = page.getByRole("checkbox", { name: /Include The\.Interview.*AV1/ });
    await expect(av1).not.toBeChecked();
    await expect(page.getByText("Already compact")).toBeVisible();
    await expect(page.getByRole("button", { name: "Compress 3 videos" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Use Smaller quality" })).toBeVisible();

    await page.getByRole("button", { name: "Include anyway" }).click();
    await expect(av1).toBeChecked();
    await page.getByRole("button", { name: "Compress 4 videos" }).click();

    await expect(page.getByText("1 copy was bigger than the original")).toBeVisible();
    await expect(page.getByText("Kept original")).toBeVisible();
    await expect(page.getByText(/1 kept as-is/)).toBeVisible();
    await page.getByRole("button", { name: "Retry at Smaller quality" }).click();
    await expect(page.getByRole("radio", { name: /Smaller/ })).toBeChecked();
    await expect(page.getByRole("button", { name: "Compress 1 video" })).toBeVisible();
  });

  test("no workbench tabs exist anymore", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("navigation", { name: /Workbenches/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Compare —/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Audit —/i })).toHaveCount(0);
  });

  test("help overlay toggles with ?", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Choose videos…" })).toBeVisible();
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Keyboard map" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Keyboard map" })).toHaveCount(0);
  });

  test("settings drawer opens with Engine section and Local AI card", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /Settings/i }).click();
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Instant Rule Mode/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /SmolLM2-360M/ })).toBeVisible();
  });
});
