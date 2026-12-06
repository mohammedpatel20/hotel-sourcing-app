// Download the best-quality video track of the Instagram reel that is open in this tab.
// Usage: open https://www.instagram.com/reel/<CODE>/ , let it play 2-3 s, paste this into the DevTools console.
// Optional: set window.FILE_NAME = "H007_Views_1_raw.mp4" before running.
//
// How it works: Instagram streams DASH segments. Each .mp4 request URL carries an `efg` query param
// (base64 JSON) describing the track (vencode_tag, duration_s). We pick the highest-quality VIDEO track
// whose duration matches the <video> element, skip audio-only and ad (".ad.") tracks, strip the
// bytestart/byteend range params to get the whole file, then save it as a blob.
(async () => {
  const v = document.querySelector('video');
  const dur = v ? v.duration : null;
  const entries = performance.getEntriesByType('resource').map(e => e.name).filter(u => u.includes('.mp4'));
  const tracks = [];
  for (const u of entries) {
    try {
      const url = new URL(u);
      const efg = url.searchParams.get('efg');
      if (!efg) continue;
      const meta = JSON.parse(atob(decodeURIComponent(efg)));
      const tag = meta.vencode_tag || '';
      if (/audio/i.test(tag) || tag.includes('.ad.')) continue;          // skip audio + ads
      if (dur && meta.duration_s && Math.abs(meta.duration_s - dur) > 1.5) continue; // wrong video
      url.searchParams.delete('bytestart');
      url.searchParams.delete('byteend');
      const q = (tag.match(/(\d{3,4})p?/) || [])[1] || 0;               // rough quality from tag
      tracks.push({ href: url.toString(), tag, q: +q, bitrate: meta.bitrate || 0 });
    } catch (e) { /* ignore non-DASH urls */ }
  }
  if (!tracks.length) return console.warn('No video track found. Play the reel for a few seconds and retry.');
  const uniq = [...new Map(tracks.map(t => [t.href.split('?')[0], t])).values()];
  uniq.sort((a, b) => (b.q - a.q) || (b.bitrate - a.bitrate));
  const best = uniq[0];
  console.log('Tracks found:', uniq.map(t => t.tag));
  console.log('Downloading:', best.tag);
  const blob = await (await fetch(best.href)).blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const code = (location.pathname.match(/\/(reel|reels|p)\/([\w-]+)/) || [])[2] || 'reel';
  a.download = window.FILE_NAME || `${code}.mp4`;
  document.body.appendChild(a); a.click(); a.remove();
  console.log('Saved', a.download, (blob.size / 1e6).toFixed(1) + ' MB');
})();
