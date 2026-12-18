// Hotel website lookup (service worker): Google the hotel like a person, take its official website (Google's hotel box,
// else the first result that is not a booking/review site), open it and read the Instagram links in its header/footer.
// Runs in one temporary background tab that is closed afterwards. Needs the optional "https://*/*" permission.
import type { BridgeResult } from "@hsa/ig-bridge";
import { fail } from "../errors";
import { createLogger } from "../log";
import { handlesFromHrefs, pickWebsite } from "./parse";
import { pageGoogleResults, pageInstagramLinks } from "./page";

const log = createLogger("ext-web");
export const WEB_ORIGINS = ["https://*/*"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const hasWebAccess = () => chrome.permissions.contains({ origins: WEB_ORIGINS });

function loaded(tabId: number, ms = 30_000): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); chrome.tabs.onUpdated.removeListener(on); resolve(); };
    const on = (id: number, info: chrome.tabs.OnUpdatedInfo) => { if (id === tabId && info.status === "complete") done(); };
    const t = setTimeout(done, ms); // slow site: read what is there
    chrome.tabs.onUpdated.addListener(on);
  });
}

async function open(tabId: number, url: string): Promise<string> {
  await chrome.tabs.update(tabId, { url });
  await sleep(400);
  await loaded(tabId);
  await sleep(1500 + Math.random() * 1000);
  return (await chrome.tabs.get(tabId)).url ?? url;
}

async function run<A extends unknown[], R>(tabId: number, func: (...a: A) => R | Promise<R>, args: A): Promise<R | null> {
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
    return (r?.result as R) ?? null;
  } catch (e) {
    log.warn({ err: e }, "could not read the page");
    return null;
  }
}

export async function findInstagram(hotelName: string, city: string | null, country: string | null): Promise<BridgeResult<"web.findInstagram">> {
  if (!(await hasWebAccess())) throw fail("NO_PERMISSION", "allow reading websites in the extension panel to look up hotel websites");
  const query = [hotelName, city, country].filter(Boolean).join(" ");
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  if (tab.id === undefined) throw fail("INTERNAL", "could not open a tab");
  const tabId = tab.id;
  try {
    const at = await open(tabId, `https://www.google.com/search?hl=en&q=${encodeURIComponent(query)}`);
    if (/\/sorry\/|consent\.google/.test(at)) {
      // Never solved automatically: say so and let the other ways run.
      return { website: null, fromWebsite: [], fromGoogle: [], detail: "Google asked for a check (open google.com in Chrome once)" };
    }
    const g = await run(tabId, pageGoogleResults, []);
    if (!g) return { website: null, fromWebsite: [], fromGoogle: [], detail: "Google results could not be read" };
    const fromGoogle = handlesFromHrefs(g.links.map((l) => l.href));
    const website = pickWebsite(g.website, g.links, hotelName);
    log.info({ query, website, hotelBox: g.website, results: g.links.length, fromGoogle }, "google read");
    if (!website) return { website: null, fromWebsite: [], fromGoogle, detail: "no official website in Google's results" };
    await open(tabId, website);
    const links = (await run(tabId, pageInstagramLinks, [])) ?? [];
    const fromWebsite = handlesFromHrefs(links);
    log.info({ website, fromWebsite }, "website read");
    return { website, fromWebsite, fromGoogle, detail: fromWebsite.length ? `Instagram linked on ${new URL(website).hostname}` : `no Instagram link on ${new URL(website).hostname}` };
  } finally {
    await chrome.tabs.remove(tabId).catch(() => undefined);
  }
}
