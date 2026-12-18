// Team onboarding: forgot password (mail via local mailpit) -> recovery link -> #/set-password; invite link
// (token_hash) -> set-password; expired link / no session -> "Link not valid". Uses throwaway users (deleted after).
// Needs local Supabase with mailpit (supabase/config.toml [inbucket] port 55324).
import { expect, test, type APIRequestContext } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { RUN, sbEnv, service } from "./helpers";

const MAILPIT = process.env.E2E_MAILPIT_URL ?? "http://127.0.0.1:55324";
const created: string[] = [];
const email = (tag: string) => `${RUN.toLowerCase()}-${tag}@local.test`;

async function makeUser(addr: string, password: string): Promise<void> {
  const { data, error } = await service().auth.admin.createUser({ email: addr, password, email_confirm: true });
  if (error) throw error;
  created.push(data.user.id);
}

/** Wait for the newest mail to `to` in mailpit and return the first auth verify link in it. */
async function recoveryLink(request: APIRequestContext, to: string): Promise<string> {
  let link: string | null = null;
  await expect.poll(async () => {
    const list = await (await request.get(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)).json() as { messages: { ID: string }[] };
    const id = list.messages[0]?.ID;
    if (!id) return null;
    const msg = await (await request.get(`${MAILPIT}/api/v1/message/${id}`)).json() as { HTML: string; Text: string };
    link = /https?:\/\/[^\s"'<>]+\/auth\/v1\/verify\?[^\s"'<>]+/.exec(msg.HTML || msg.Text)?.[0]?.replaceAll("&amp;", "&") ?? null;
    return link;
  }, { timeout: 20_000 }).not.toBeNull();
  return link!;
}

test.afterAll(async () => {
  for (const id of created) await service().auth.admin.deleteUser(id);
});

test("forgot password mails a recovery link that opens #/set-password and sets a new password", async ({ page, request, baseURL }) => {
  const addr = email("reset");
  await makeUser(addr, "old-password-1");

  await page.goto("/#/login");
  await page.getByTestId("forgot-open").click();
  await expect(page.getByTestId("login-password")).toHaveCount(0);
  await page.getByTestId("login-email").fill(addr);
  const recover = page.waitForRequest((r) => r.url().includes("/auth/v1/recover"));
  await page.getByTestId("forgot-submit").click();
  await expect(page.getByTestId("forgot-sent")).toBeVisible();
  // The app asks GoTrue to come back to origin + base path. (Locally GoTrue swaps a non-allow-listed redirect for
  // site_url, so the mail link itself may point elsewhere; hosted: add the Pages URL to Redirect URLs.)
  expect(new URL((await recover).url()).searchParams.get("redirect_to")).toBe(`${new URL(baseURL!).origin}/`);

  const link = await recoveryLink(request, addr);
  // Follow the verify link ourselves and open its token fragment on this app (what the real redirect does).
  const res = await request.get(link, { maxRedirects: 0 });
  const location = res.headers()["location"]!;
  const hash = new URL(location).hash;
  expect(hash).toContain("access_token=");
  expect(hash).toContain("type=recovery");

  await page.goto(`/${hash}`);
  await expect(page).toHaveURL(/#\/set-password$/);
  await expect(page.getByTestId("set-password-form")).toContainText(addr);
  expect(page.url()).not.toContain("access_token");

  await page.getByTestId("set-password-new").fill("new-password-1");
  await page.getByTestId("set-password-repeat").fill("different-1");
  await page.getByTestId("set-password-submit").click();
  await expect(page.getByTestId("set-password-form")).toContainText(/do not match/);
  await page.getByTestId("set-password-repeat").fill("new-password-1");
  await page.getByTestId("set-password-submit").click();
  // New users are inactive until an admin activates them.
  await expect(page.getByTestId("no-profile")).toContainText(/not active yet/);

  // The new password works.
  const anon = createClient(sbEnv().API_URL!, sbEnv().ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await anon.auth.signInWithPassword({ email: addr, password: "new-password-1" });
  expect(error).toBeNull();
});

test("invite link (token_hash) opens the welcome set-password screen", async ({ page }) => {
  const addr = email("invite");
  const { data, error } = await service().auth.admin.generateLink({ type: "invite", email: addr });
  if (error) throw error;
  created.push(data.user.id);
  await page.goto(`/?token_hash=${data.properties.hashed_token}&type=invite#/`);
  await expect(page).toHaveURL(/\/#\/set-password$/);
  expect(page.url()).not.toContain("token_hash");
  await expect(page.getByTestId("set-password-form")).toContainText(/Welcome/);
  await expect(page.getByTestId("set-password-form")).toContainText(addr);
});

test("expired link and plain #/set-password without a session show 'Link not valid'", async ({ page }) => {
  await page.goto("/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");
  await expect(page).toHaveURL(/#\/set-password$/);
  await expect(page.getByTestId("set-password-invalid")).toContainText(/expired/);
  await page.goto("/#/set-password");
  await page.reload();
  await expect(page.getByTestId("set-password-invalid")).toBeVisible();
  await page.getByRole("link", { name: "Go to sign in" }).click();
  await expect(page.getByTestId("login-form")).toBeVisible();
});
