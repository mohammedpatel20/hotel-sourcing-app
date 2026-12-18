// Functions injected into the Instagram / Client Portal tab via chrome.scripting.executeScript({ func }).
// Each MUST be self-contained: Chrome serialises the function source, so no imports, no outer variables,
// no helpers. Keep return values JSON-serialisable. Parsing happens in the service worker (parse.ts).

/**
 * Session state of the tab (no network). sessionid is HttpOnly; ds_user_id is readable and set only when logged in, but it
 * survives a session Instagram has ended. A login form or "Log in" link on the page is the truth then.
 */
export function pageSessionState(): { loggedIn: boolean; path: string } {
  const wall = /^\/accounts\/login/.test(location.pathname) || document.querySelector('input[type="password"], a[href^="/accounts/login"]') !== null;
  return { loggedIn: !wall && /(?:^|;\s*)ds_user_id=\d+/.test(document.cookie), path: location.pathname };
}

/**
 * Same-origin fetch from the Instagram tab with the headers the site's own web client sends
 * (app id read from the page when present, csrf from the cookie). Credentials are the user's session.
 */
export async function pageIgFetch(path: string, method: "GET" | "POST", body: string | null): Promise<{ status: number; url: string; text: string; redirected: boolean }> {
  const csrf = (document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/) || [])[1] || "";
  const html = document.documentElement ? document.documentElement.innerHTML.slice(0, 2_000_000) : "";
  const appId = (html.match(/"X-IG-App-ID":"(\d+)"/) || html.match(/"appId":"(\d+)"/) || [])[1] || "936619743392459";
  const headers: Record<string, string> = { "X-IG-App-ID": appId, "X-Requested-With": "XMLHttpRequest", "X-CSRFToken": csrf, Accept: "*/*" };
  if (body !== null) headers["Content-Type"] = "application/x-www-form-urlencoded";
  try {
    const r = await fetch(path, { method, headers, body, credentials: "include", redirect: "follow" });
    const text = await r.text();
    return { status: r.status, url: r.url, text: text.slice(0, 15_000_000), redirected: r.redirected };
  } catch (e) {
    return { status: 0, url: path, text: String(e), redirected: false };
  }
}

/**
 * Fallback for listReels (port of ig_reels_grid_label.js): scroll the Reels grid, return reel links with their cover.
 * Collected after every scroll because Instagram removes rows that left the screen.
 */
export async function pageCollectGrid(scrolls: number): Promise<{ href: string; cover: string | null }[]> {
  const found = new Map<string, string | null>();
  const collect = () => {
    for (const a of Array.from(document.querySelectorAll("a"))) {
      const href = a.getAttribute("href") || "";
      if (!/\/(reel|reels|p)\/[\w-]+/.test(href)) continue;
      let cover: string | null = a.querySelector("img")?.src || null;
      if (!cover) {
        for (const el of Array.from(a.querySelectorAll<HTMLElement>("[style*='background-image']"))) {
          const m = el.style.backgroundImage.match(/url\(["']?(https:[^"')]+)["']?\)/);
          if (m) { cover = m[1] ?? null; break; }
        }
      }
      if (!found.get(href)) found.set(href, cover);
    }
  };
  for (let i = 0; i < 10 && !document.querySelector('a[href*="/reel/"]'); i++) await new Promise((r) => setTimeout(r, 800));
  collect();
  for (let i = 0; i < scrolls; i++) {
    window.scrollBy(0, 3000);
    await new Promise((r) => setTimeout(r, 1300 + Math.random() * 700));
    collect();
  }
  return Array.from(found, ([href, cover]) => ({ href, cover }));
}

/**
 * Fallback for search (port of ig_search_results.js): type in Instagram's own search box on /explore/ and read the
 * accounts it lists. Ignored: links on the page before (menu, own profile) and the "recent searches" shown on focus.
 */
export async function pageSearchAccounts(query: string): Promise<{ href: string; text: string; verified: boolean }[]> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const links = () => Array.from(document.querySelectorAll("a")).filter((a) => /^\/[\w.]+\/$/.test(a.getAttribute("href") || ""));
  const box = () => document.querySelector<HTMLInputElement>('input[aria-label="Search input"], input[placeholder="Search"], main input[type="text"], input[type="search"]');
  for (let i = 0; i < 10 && !box(); i++) {
    if (i === 4) (document.querySelector('svg[aria-label="Search"]')?.closest("a, [role=button]") as HTMLElement | null)?.click();
    await wait(700);
  }
  const input = box();
  if (!input) return [];
  const before = new Set(links().map((a) => a.getAttribute("href")));
  const fresh = () => links().filter((a) => !before.has(a.getAttribute("href")) && a.innerText.trim());
  const key = () => fresh().map((a) => a.getAttribute("href")).join();
  input.click();
  input.focus();
  await wait(1200);
  const recent = key();
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (set) set.call(input, query); else input.value = query;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  for (let i = 0; i < 12; i++) {
    await wait(700);
    if (!key() || key() === recent) continue;
    await wait(1000); // let the list settle
    return fresh().slice(0, 10).map((a) => ({
      href: a.getAttribute("href") || "", text: a.innerText, verified: Boolean(a.querySelector('svg[aria-label="Verified"]')),
    }));
  }
  return [];
}

/** Last fallback for a profile: what the open profile page shows. */
export async function pageProfile(username: string): Promise<{ title: string; header: string; html: string }> {
  for (let i = 0; i < 10; i++) {
    if (document.title.toLowerCase().includes(`@${username.toLowerCase()}`)) break;
    await new Promise((r) => setTimeout(r, 700));
  }
  const html = document.documentElement.innerHTML;
  const id = html.match(/"profile_id":"\d+"|"profilePage_\d+"/);
  return { title: document.title, header: ((document.querySelector("header") ?? document.querySelector("main") ?? document.body) as HTMLElement).innerText.slice(0, 2000), html: id ? id[0] : "" };
}

/** Fallback for reel.download (port of ig_download_best_mp4.js): play muted briefly, return DASH segment URLs + duration. */
export async function pageCollectVideoUrls(): Promise<{ urls: string[]; durationS: number | null; gone: boolean }> {
  for (let i = 0; i < 8 && !document.querySelector("video"); i++) await new Promise((r) => setTimeout(r, 700));
  const v = document.querySelector("video");
  if (v) {
    v.muted = true;
    await v.play().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 3000));
    v.pause();
  }
  const urls = performance.getEntriesByType("resource").map((e) => e.name).filter((u) => u.includes(".mp4"));
  const gone = !v && /isn(?:'|\u2019)t available|page not found/i.test(document.body.innerText);
  return { urls, durationS: v && Number.isFinite(v.duration) ? v.duration : null, gone };
}

/** What the page shows, in one line, for error messages when an expected thing is missing. */
export function pageSummary(): string {
  const main = (document.querySelector("main") ?? document.body) as HTMLElement;
  return `${location.pathname} | ${document.title} | ${document.querySelectorAll("a").length} links | ${main.innerText.replace(/\s+/g, " ").slice(0, 160)}`;
}

/**
 * Client Portal list page (port of portal_extract_ig_links.js): find hotel cards = outermost elements whose
 * text contains exactly one "#H123" id, then return the card text + instagram links inside it.
 */
export function pagePortalCards(): { id: string; text: string; links: { href: string; label: string }[] }[] {
  const ID = /#H\d{3,}/g;
  const count = (el: Element | null) => (el ? ((el as HTMLElement).innerText || "").match(ID)?.length ?? 0 : 0);
  const out: { id: string; text: string; links: { href: string; label: string }[] }[] = [];
  const seen = new Set<Element>();
  const candidates = Array.from(document.querySelectorAll("body *")).filter((el) => {
    const t = (el as HTMLElement).innerText;
    return !!t && t.length < 5000 && /#H\d{3,}/.test(t);
  });
  for (const el of candidates) {
    if (count(el) !== 1) continue;
    let card: Element = el;
    while (card.parentElement && count(card.parentElement) === 1) card = card.parentElement;
    if (seen.has(card)) continue;
    seen.add(card);
    const text = ((card as HTMLElement).innerText || "").slice(0, 2000);
    const id = (text.match(/#H\d{3,}/) || [""])[0].slice(1);
    const links = Array.from(card.querySelectorAll("a"))
      .filter((a) => /instagram\.com/i.test(a.href))
      .map((a) => ({ href: a.href, label: (a.innerText || a.getAttribute("aria-label") || a.title || "").slice(0, 80) }));
    out.push({ id, text, links });
  }
  return out;
}
