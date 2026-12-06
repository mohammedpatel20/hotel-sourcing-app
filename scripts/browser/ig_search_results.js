// Read the account results shown in Instagram's search box.
// Usage: on https://www.instagram.com/explore/ type a hotel name in the Search box, wait 2-3 s, paste this.
// Prints the top accounts as "handle ~ display name".
[...document.querySelectorAll('a')]
  .filter(a => /^\/[\w.]+\/$/.test(a.getAttribute('href')) && a.innerText.trim() &&
               a.getBoundingClientRect().top > 60 && a.getBoundingClientRect().top < 500)
  .slice(0, 6)
  .map(a => a.innerText.replace(/\n+/g, ' ~ '))
  .join('\n');
