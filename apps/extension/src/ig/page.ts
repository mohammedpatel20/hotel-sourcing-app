// Functions injected into the Instagram / Client Portal tab via chrome.scripting.executeScript({ func }).
// Each MUST be self-contained: Chrome serialises the function source, so no imports, no outer variables,
// no helpers. Keep return values JSON-serialisable. Parsing happens in the service worker (parse.ts).

/** Session state of the tab (no network). sessionid is HttpOnly; ds_user_id is readable and set only when logged in. */
export function pageSessionState(): { loggedIn: boolean; path: string } {
  return { loggedIn: /(?:^|;\s*)ds_user_id=\d+/.test(document.cookie), path: location.pathname };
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

/** Fallback for listReels (port of ig_reels_grid_label.js): scroll the Reels grid, return reel hrefs. */
export async function pageCollectGrid(scrolls: number): Promise<string[]> {
  for (let i = 0; i < scrolls; i++) {
    window.scrollBy(0, 3000);
    await new Promise((r) => setTimeout(r, 1300 + Math.random() * 700));
  }
  return Array.from(document.querySelectorAll("a"))
    .map((a) => a.getAttribute("href") || "")
    .filter((h) => /\/(reel|reels|p)\/[\w-]+/.test(h));
}

/** Fallback for reel.download (port of ig_download_best_mp4.js): play muted briefly, return DASH segment URLs + duration. */
export async function pageCollectVideoUrls(): Promise<{ urls: string[]; durationS: number | null }> {
  const v = document.querySelector("video");
  if (v) {
    v.muted = true;
    await v.play().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 3000));
    v.pause();
  }
  const urls = performance.getEntriesByType("resource").map((e) => e.name).filter((u) => u.includes(".mp4"));
  return { urls, durationS: v && Number.isFinite(v.duration) ? v.duration : null };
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
