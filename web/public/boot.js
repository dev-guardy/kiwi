// Before the first paint: the reader's theme and text size, from what this browser remembers.
// The page (written by the server, or drawn by the app) then arrives in the right colours and
// at the right size instead of changing to them a moment later. A file of its own, loaded in
// the head, because the content security policy allows no inline script. Keep it tiny and
// dependency-free; the app reads the same keys (src/app.tsx, src/appearance.ts).
(() => {
  try {
    const root = document.documentElement;
    let theme = localStorage.getItem('kiwi.theme');
    if (theme !== 'light' && theme !== 'dark')
      theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    root.dataset.theme = theme;
    // The browser's own bar in the page's canvas (src/app.tsx keeps it so).
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'dark' ? '#030507' : '#f5f7fa');
    const text = localStorage.getItem('kiwi.text');
    if (text === 'small' || text === 'large') root.dataset.text = text;
    // The box of contents a reader folded away stays folded on the page the server wrote (src/components/Outline.tsx).
    if (localStorage.getItem('kiwi.toc') === 'closed') root.dataset.toc = 'closed';
  } catch {
    /* storage forbidden: the defaults */
  }
})();
