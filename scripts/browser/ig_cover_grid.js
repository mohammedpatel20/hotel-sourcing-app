// Show cover images of many reels side by side with index labels (fast visual triage).
// Usage: on https://www.instagram.com/ (logged in), set window.CODES = ['DTSmK8LjDqL', ...] then paste.
// Fetches each post page, reads og:image + caption start, and draws a labelled grid over the page.
// Close the grid with: document.getElementById('grid').remove()
(async () => {
  const codes = window.CODES || [];
  window._res = [];
  for (const [i, code] of codes.entries()) {
    try {
      const h = await (await fetch(`/p/${code}/`, { credentials: 'include' })).text();
      const img = (h.match(/property="og:image" content="([^"]+)"/) || [])[1];
      const d = (h.match(/og:description" content="([^"]*)"/) || [])[1] || '';
      window._res[i] = { i, code, img: img ? img.replace(/&amp;/g, '&') : null, caption: d.slice(0, 160) };
    } catch (e) { window._res[i] = { i, code, err: String(e) }; }
    await new Promise(r => setTimeout(r, 800));   // be gentle
  }
  document.getElementById('grid')?.remove();
  const g = document.createElement('div');
  g.id = 'grid';
  g.style.cssText = 'position:fixed;inset:0;z-index:999999;background:#fff;display:grid;grid-template-columns:repeat(10,1fr);gap:3px;padding:3px;overflow:auto';
  window._res.forEach(r => {
    g.innerHTML += `<div style="position:relative"><img src="${r.img}" referrerpolicy="no-referrer" style="width:100%;aspect-ratio:9/16;object-fit:cover;display:block"><span style="position:absolute;top:0;left:0;background:#000;color:#ff0;font:bold 14px sans-serif;padding:1px 4px">${r.i}</span></div>`;
  });
  document.body.appendChild(g);
  console.table(window._res.map(r => ({ i: r.i, code: r.code, caption: r.caption })));
})();
