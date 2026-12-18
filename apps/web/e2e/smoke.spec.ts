import { expect, test } from "@playwright/test";

// Mock mode (NEXT_PUBLIC_API_MOCKS=1): MSW serves /api/*.
async function login(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@local.test");
  await page.getByLabel("Password").fill("admin12345");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Hotels" })).toBeVisible();
}

test("hotels list renders and filters", async ({ page }) => {
  await login(page);
  await expect(page).toHaveTitle("Hotel Video QC");
  await expect(page.getByTestId("hotel-row")).toHaveCount(3);
  await expect(page.getByText("Azure Bay Resort")).toBeVisible();
  await page.getByLabel("Search").fill("nordlys");
  await expect(page.getByTestId("hotel-row")).toHaveCount(1);
});

test("QC approve via keyboard with optimistic update", async ({ page }) => {
  await login(page);
  await page.getByText("Azure Bay Resort").first().click();
  await expect(page.getByTestId("clip-card")).toHaveCount(10);
  const focused = page.locator('[data-testid="clip-card"][data-focused="true"]');
  await expect(focused).toHaveAttribute("data-status", "pending");
  const id = await focused.getAttribute("data-clip-id");
  await page.keyboard.press("4");
  await page.keyboard.press("a");
  const card = page.locator(`[data-clip-id="${id}"]`);
  await expect(card).toHaveAttribute("data-status", "approved", { timeout: 300 });
  await expect(page.getByTestId("approved-count")).toContainText("3/10");
  // focus moved to another pending clip; R without remark asks for one
  await page.keyboard.press("r");
  await expect(page.locator('[data-focused="true"] textarea')).toBeFocused();
});

test("review queue advances", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: "Review" }).click();
  const remaining = page.getByTestId("remaining");
  await expect(remaining).toContainText("pending");
  const before = Number((await remaining.innerText()).split(" ")[0]);
  const firstId = await page.getByTestId("clip-card").getAttribute("data-clip-id");
  await page.keyboard.press("a");
  await expect(page.getByTestId("clip-card")).not.toHaveAttribute("data-clip-id", firstId!);
  await expect(remaining).toContainText(`${before - 1} pending`);
});

test("jobs page shows failed jobs and runner", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: "Jobs" }).click();
  await expect(page.locator('[data-testid="job-row"][data-status="failed"]').first()).toBeVisible();
  await expect(page.getByTestId("runner-state").first()).toHaveText("online");
  await page.locator('[data-testid="job-row"][data-status="failed"]').first().getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText(/Retry queued/)).toBeVisible();
});

test("mobile viewport review", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await login(page);
  await page.goto("/review");
  await expect(page.getByTestId("clip-card")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("remaining")).toBeVisible();
  await ctx.close();
});
