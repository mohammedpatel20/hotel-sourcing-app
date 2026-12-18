// Functions injected into Google / hotel website tabs. Self-contained (serialised by chrome.scripting).

/** Google results page: the hotel box's "Website" button and the organic result links (Google redirect URLs resolved). */
export function pageGoogleResults(): { website: string | null; links: { href: string; text: string }[] } {
  const real = (h: string) => {
    try {
      const u = new URL(h, location.href);
      if (u.hostname.endsWith("google.com") && u.pathname === "/url") return u.searchParams.get("q") || u.searchParams.get("url") || "";
      return u.href;
    } catch { return ""; }
  };
  let website: string | null = null;
  for (const a of Array.from(document.querySelectorAll("a"))) {
    const t = (a.innerText || a.getAttribute("aria-label") || "").trim().toLowerCase();
    if (t === "website" || t === "visit website") { website = real(a.getAttribute("href") || ""); if (website) break; }
  }
  const links: { href: string; text: string }[] = [];
  for (const a of Array.from(document.querySelectorAll("#search a, #rso a"))) {
    const href = real(a.getAttribute("href") || "");
    if (!/^https?:/.test(href) || /google\./.test(new URL(href).hostname)) continue;
    links.push({ href, text: ((a as HTMLElement).innerText || "").slice(0, 120) });
  }
  return { website, links: links.slice(0, 40) };
}

/** Hotel website: every Instagram link on the page (footer included; scrolls once so lazy footers render). */
export async function pageInstagramLinks(): Promise<string[]> {
  window.scrollTo(0, document.body.scrollHeight);
  await new Promise((r) => setTimeout(r, 1500));
  const hrefs = Array.from(document.querySelectorAll("a")).map((a) => a.href).filter((h) => /instagram\.com\//i.test(h));
  // icons built by scripts sometimes keep the URL only in the markup
  const inHtml = document.documentElement.innerHTML.match(/https?:\/\/(?:www\.)?instagram\.com\/[A-Za-z0-9._]+/gi) ?? [];
  return [...new Set([...hrefs, ...inHtml])].slice(0, 30);
}
