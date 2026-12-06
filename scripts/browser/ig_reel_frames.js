// Quick quality check of an open reel without watching it fully.
// Usage: open https://www.instagram.com/reel/<CODE>/ , paste into the console.
// It pauses the video and steps through 5 points (10/30/50/70/90%). Take a screenshot at each step
// (or watch the console prompts). Long reels may not seek until they have buffered; press play first.
(async () => {
  const v = document.querySelector('video');
  if (!v) return console.warn('No video on this page');
  v.muted = true;
  await v.play().catch(() => {});
  await new Promise(r => setTimeout(r, 2000));
  v.pause();
  console.log('Duration:', v.duration.toFixed(1), 's');
  for (const p of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    v.currentTime = v.duration * p;
    await new Promise(r => setTimeout(r, 1500));
    console.log(`Frame at ${Math.round(p * 100)}% (${v.currentTime.toFixed(1)} s). Check: text? logo? face? stacked? dark?`);
  }
})();
