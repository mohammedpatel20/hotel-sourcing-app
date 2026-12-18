import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("logged-out visitor is redirected to the login page", async ({ page }) => {
  for (const hash of ["#/", "#/hotels/00000000-0000-0000-0000-000000000000", "#/review", "#/jobs", "#/team", "#/settings"]) {
    await page.goto(`/${hash}`);
    await expect(page).toHaveURL(/#\/login$/);
    await expect(page.getByTestId("login-form")).toBeVisible();
  }
});

test("wrong password shows an error and stays on login", async ({ page }) => {
  await page.goto("/#/login");
  await page.getByTestId("login-email").fill("sourcer1@local.test");
  await page.getByTestId("login-password").fill("wrong-password");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("login-form")).toContainText(/invalid/i);
  await expect(page).toHaveURL(/#\/login$/);
});

test("sign out returns to login and protected pages redirect again", async ({ page }) => {
  await login(page, "sourcer1");
  await expect(page.getByTestId("nav-team")).toHaveCount(0); // sourcer: no Team tab
  await page.getByTestId("sign-out").click();
  await expect(page).toHaveURL(/#\/login$/);
  await page.goto("/#/jobs");
  await expect(page).toHaveURL(/#\/login$/);
});
