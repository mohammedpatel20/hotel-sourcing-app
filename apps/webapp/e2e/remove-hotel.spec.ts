import { expect, test } from "@playwright/test";
import { cleanup, hotelsByPrefix, insertHotel, login, RUN, userId } from "./helpers";

test.afterAll(async () => cleanup());

test("owner removes a hotel from the list and from its page", async ({ page }) => {
  const me = await userId("sourcer1@local.test");
  await insertHotel(`${RUN}R1`, "Remove Me One", me);
  const two = await insertHotel(`${RUN}R2`, "Remove Me Two", me);
  await login(page, "sourcer1");
  page.on("dialog", (d) => void d.accept());

  const row = page.getByTestId("hotel-row").filter({ hasText: `${RUN}R1` });
  await row.getByTestId("remove-hotel").click();
  await expect(row).toHaveCount(0);

  await page.goto(`/#/hotels/${two}`);
  await expect(page.getByTestId("hotel-name")).toHaveText("Remove Me Two");
  await page.getByTestId("remove-hotel").click();
  await expect(page.getByTestId("hotel-row").first().or(page.getByTestId("hotels-empty"))).toBeVisible();
  expect(await hotelsByPrefix()).toEqual([]);
});
