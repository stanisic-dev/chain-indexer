import { expect, test, type Page } from "@playwright/test";

/** Fails the test on any console error, uncaught exception or failed request. */
function watch(page: Page) {
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => problems.push(`failed: ${r.url()}`));
  page.on("response", (r) => r.status() >= 400 && problems.push(`HTTP ${r.status()}: ${r.url()}`));
  return problems;
}

async function noHorizontalScroll(page: Page) {
  const [sw, cw] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth,
  ]);
  expect(sw).toBeLessThanOrEqual(cw + 1);
}

test.describe("token page (Base snapshot)", () => {
  test("renders the pool, stats and every panel", async ({ page }) => {
    const problems = watch(page);
    await page.goto("./");
    await expect(page.locator(".pair")).toHaveText("WETH / USDC");
    await expect(page.locator(".stat")).toHaveCount(6);
    await expect(page.locator("#traders tbody tr")).toHaveCount(12);
    await expect(page.locator("#whales li").first()).toBeVisible();
    await expect(page.locator("#dist .bar-row")).not.toHaveCount(0);
    await expect(page.locator("#top-holders .bar-row")).not.toHaveCount(0);
    await noHorizontalScroll(page);
    expect(problems).toEqual([]);
  });

  test("candle interval, whale threshold and tooltip respond", async ({ page }) => {
    await page.goto("./");
    const note = page.locator("#candle-note");
    await page.locator("#intervals button", { hasText: "15m" }).click();
    await expect(note).toContainText("of 15m");
    await expect(page.locator("#intervals button", { hasText: "15m" })).toHaveAttribute("aria-pressed", "true");
    const before = await page.locator("#whales li").count();
    await page.locator("#whale-seg button", { hasText: "Top 1%" }).click();
    expect(await page.locator("#whales li").count()).toBeLessThanOrEqual(before);
    const canvas = page.locator("#candles");
    await canvas.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
    await expect(page.locator("#candle-tip")).toBeVisible();
    await expect(page.locator("#candle-tip")).toContainText("Open");
  });

  test("address drawer opens from the table and closes with Escape", async ({ page }) => {
    await page.goto("./");
    await page.locator("#traders [data-addr]").first().click();
    const modal = page.getByRole("dialog");
    await expect(modal).toBeVisible();
    await expect(modal).toContainText("Swaps");
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
  });

  test("theme toggle switches and persists", async ({ page }) => {
    await page.goto("./");
    const initial = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.locator("#theme").click();
    const next = await page.evaluate(() => document.documentElement.dataset.theme);
    expect(next).not.toBe(initial);
    await page.reload();
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(next);
  });

  test("local mode without an API explains how to start it", async ({ page }) => {
    await page.route("http://localhost:8787/**", (r) => r.abort());
    await page.goto("./");
    await page.locator("#source button", { hasText: "Local anvil" }).click();
    await expect(page.locator("main")).toContainText("docker compose up");
    await expect(page).toHaveURL(/source=live/);
  });
});

test.describe("reorg visualiser", () => {
  test("steps through a recorded fork and rollback", async ({ page }) => {
    const problems = watch(page);
    await page.goto("./#reorg");
    await expect(page.locator("#rv-count")).toHaveText(/step 1 \//);
    await expect(page.locator("#rv-prev")).toBeDisabled();
    const fork = page.locator("#rv-log li", { hasText: "Node switched branch" });
    await fork.click();
    await expect(page.locator("#rv-now")).toContainText("Node switched branch");
    await expect(page.locator("#rv-lanes .blk.orphan").first()).toBeVisible();
    await expect(page.locator("#rv-lanes .blk.stale").first()).toBeVisible();
    await page.locator("#rv-log li", { hasText: "Rolled back to common ancestor" }).first().click();
    await page.locator("#rv-next").click();
    await page.locator("#rv-next").click();
    await expect(page.locator("#rv-lanes .blk.stale")).toHaveCount(0);
    await noHorizontalScroll(page);
    expect(problems).toEqual([]);
  });

  test("play advances on its own and pause stops it", async ({ page }) => {
    await page.goto("./#reorg");
    await page.locator("#rv-play").click();
    await expect(page.locator("#rv-count")).toHaveText(/step 2 \//, { timeout: 4_000 });
    await page.locator("#rv-play").click();
    const at = await page.locator("#rv-count").textContent();
    await page.waitForTimeout(2_000);
    await expect(page.locator("#rv-count")).toHaveText(at!);
  });

  test("tabs keep the view in the URL hash", async ({ page }) => {
    await page.goto("./");
    await page.getByRole("tab", { name: "Reorg visualiser" }).click();
    await expect(page).toHaveURL(/#reorg$/);
    await expect(page.getByRole("tab", { name: "Reorg visualiser" })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Token" }).click();
    await expect(page.locator(".pair")).toBeVisible();
  });
});
