// Extract the Instagram links shown on each hotel card of the client sourcing portal.
// Usage: open the portal's Hotels list (logged in), wait for cards to load, paste into the console.
// Output: one line per link "HotelID | Hotel IG / Chain IG | handle". Verify each handle on Instagram:
// portal links can be outdated or point to the wrong hotel.
[...document.querySelectorAll('a')]
  .filter(a => /instagram/.test(a.href))
  .map(a => {
    let el = a, id = null;
    for (let i = 0; i < 8 && el; i++) {
      el = el.parentElement;
      const m = el && el.innerText.match(/#(H\d{3})/g);
      if (m && m.length === 1) { id = m[0].slice(1); break; }
    }
    const type = a.innerText.includes('Chain') ? 'Chain IG' : 'Hotel IG';
    const handle = a.href.replace(/^https?:\/\/(www\.)?instagram\.com\//, '').split('?')[0].replace(/\/$/, '');
    return `${id} | ${type} | ${handle}`;
  })
  .join('\n');
