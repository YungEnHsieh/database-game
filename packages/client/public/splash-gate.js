// The splash only greets a load of the lobby (/, /zh-tw/); elsewhere and for ?auto=1 only its progress bar shows, until the page is
// drawn (docs/SPEC-asset-tiers.md §1.3; index.html, main.tsx).
// docs/SPEC-seo-zh.md §4: the Chinese home page /zh-tw/ is the lobby too.
if (!/^\/(?:zh-tw\/?)?$/.test(location.pathname) || /[?&]auto=1(&|$)/.test(location.search)) document.getElementById('splash').classList.add('bare');
// docs/SPEC-seo-basics.md §2: the static #about page is for readers without JavaScript; the game replaces it.
document.getElementById('about')?.remove();
