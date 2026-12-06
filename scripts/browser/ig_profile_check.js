// Check a list of Instagram handles: exists? name, posts, followers, bio start.
// Usage: on https://www.instagram.com/ (logged in), set window.HANDLES = ['centara_korat','hotelmi'] then paste.
// It opens each profile in a hidden iframe-free way by navigating one by one, so run it from a spare tab.
// Simpler alternative: open https://www.instagram.com/<handle>/ and run only the HEADER line below.
//
// HEADER line (run on any profile page):
//   document.querySelector('header')?.innerText.replace(/\n+/g,' | ') || 'NOT AVAILABLE'
(async () => {
  const handles = window.HANDLES || [];
  const out = [];
  for (const h of handles) {
    const w = window.open(`https://www.instagram.com/${h}/`, '_blank');
    await new Promise(r => setTimeout(r, 4000 + Math.random() * 2000));   // human pace
    let txt = 'NOT AVAILABLE';
    try { txt = w.document.querySelector('header')?.innerText.replace(/\n+/g, ' | ').slice(0, 200) || txt; } catch (e) {}
    out.push(`${h} => ${txt}`);
    w.close();
  }
  console.log(out.join('\n'));
})();
