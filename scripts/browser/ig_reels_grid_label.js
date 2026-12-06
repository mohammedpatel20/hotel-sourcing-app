// Label every reel on a profile's Reels tab with an index number and print index -> shortcode.
// Usage: open https://www.instagram.com/<handle>/reels/ , paste into the console.
// Then screenshot / eyeball the grid and pick reels by number. window._codes keeps the list.
(async () => {
  const SCROLLS = window.SCROLLS || 6;          // more scrolls = more reels loaded
  for (let i = 0; i < SCROLLS; i++) { window.scrollBy(0, 3000); await new Promise(r => setTimeout(r, 1300)); }
  document.querySelectorAll('span._lbl').forEach(s => s.remove());
  const as = [...document.querySelectorAll('a')].filter(a => /\/(reel|p)\/[\w-]+/.test(a.getAttribute('href') || ''));
  as.forEach((a, i) => {
    a.style.position = 'relative';
    const s = document.createElement('span');
    s.className = '_lbl'; s.textContent = i;
    s.style.cssText = 'position:absolute;top:0;left:0;z-index:99;background:#ff0;color:#000;font:bold 40px sans-serif;padding:2px 8px';
    a.appendChild(s);
  });
  document.body.style.zoom = window.ZOOM || '0.3';   // see the whole grid at once
  window.scrollTo(0, 0);
  window._codes = as.map(a => a.getAttribute('href').match(/\/(reel|p)\/([\w-]+)/)[2]);
  console.log(window._codes.map((c, i) => `${i}: https://www.instagram.com/reel/${c}/`).join('\n'));
})();
