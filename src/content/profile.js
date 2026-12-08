// Reads the user's LinkedIn profile, one page at a time, when the extension asks.
(() => {
  if (!location.hostname.endsWith('linkedin.com')) return;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const clean = (text) => (text ?? '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  const trimSlash = (path) => decodeURIComponent(path).replace(/\/+$/, '').toLowerCase();

  // What follows these headings is not about the user, and sometimes names other people.
  const END = /^(langue du profil|profile language|profil public et url|public profile & url|personnes que vous pourriez connaître|people you may know|vous aimerez peut-être|you might like|plus de profils pour vous|more profiles for you|options de publicités|ad options)\b/im;

  const section = (pattern) => [...document.querySelectorAll('main h2')]
    .find((h) => pattern.test(h.innerText.trim()))?.closest('section');

  /**
   * Lists load as you scroll (jumping straight to the bottom is not enough): go down one screen at a
   * time until staying at the bottom without the text growing.
   */
  async function loadAll() {
    let length = 0;
    for (let stable = 0, i = 0; stable < 3 && i < 60; i++) {
      const main = document.querySelector('main');
      const scroller = main && main.scrollHeight > main.clientHeight + 10 ? main : document.scrollingElement;
      scroller.scrollTop += scroller.clientHeight * 0.8;
      await sleep(600);
      const now = main?.innerText.length ?? 0;
      const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 5;
      stable = atBottom && now === length ? stable + 1 : 0;
      length = now;
    }
    await loadList();
  }

  /**
   * Some lists (skills) only load the next batch when their end is on screen, while the bottom of the
   * page is much further: go back to the end of the list as long as it grows.
   */
  async function loadList() {
    let length = 0;
    for (let stable = 0, i = 0; stable < 4 && i < 80; i++) {
      const list = document.querySelector('main section') ?? document.querySelector('main');
      const end = list && [...list.querySelectorAll('*')].reverse().find((e) => e.getClientRects().length);
      if (!end) return;
      // Back and forth: loading is triggered when the end of the list enters the screen.
      list.scrollIntoView({ block: 'start' });
      await sleep(200);
      end.scrollIntoView({ block: 'center' });
      await sleep(700);
      const now = list.innerText.length;
      stable = now === length ? stable + 1 : 0;
      length = now;
    }
  }

  async function waitFor(find) {
    for (let i = 0; i < 20; i++) {
      const found = find();
      if (found) return found;
      await sleep(400);
    }
    return null;
  }

  /** Full addresses behind the links: LinkedIn only shows the domain, and goes through a redirect. */
  function linksIn(node) {
    const addresses = [...(node?.querySelectorAll('a[href]') ?? [])].map((a) => {
      const url = new URL(a.href);
      return (url.hostname.endsWith('linkedin.com') && url.searchParams.get('url')) || url.href;
    });
    return [...new Set(addresses)].filter((address) =>
      /^https?:/i.test(address) && !/^https?:\/\/([^/]+\.)?linkedin\.com\//i.test(address));
  }

  async function read(kind) {
    if (kind === 'contact') {
      const dialog = await waitFor(() => document.querySelector('dialog[open], [role="dialog"]'));
      return { text: clean(dialog?.innerText), links: linksIn(dialog) };
    }
    if (kind === 'top') {
      // The first heading of the page is the name; its section holds the headline and location.
      const header = await waitFor(() => document.querySelector('main h1, main h2')?.closest('section'));
      // Only your own profile offers edit links.
      const own = Boolean(await waitFor(() => document.querySelector('main a[href*="/edit/"]')));
      const about = section(/^(infos|about)$/i);
      return { own, text: clean([header?.innerText, about?.innerText].filter(Boolean).join('\n\n')) };
    }
    await waitFor(() => document.querySelector('main')?.innerText.trim());
    await loadAll();
    // The wanted list is the first section; suggestions and the footer come after.
    const text = (document.querySelector('main section') ?? document.querySelector('main'))?.innerText ?? '';
    const end = text.search(END);
    return { text: clean(end >= 0 ? text.slice(0, end) : text) };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || message?.type !== 'profile:read') return false;
    // During a navigation, the previous page may still answer.
    if (trimSlash(location.pathname) !== trimSlash(message.path)) {
      sendResponse({ wrongPage: true });
      return false;
    }
    read(message.kind).then(sendResponse, () => sendResponse({ text: '' }));
    return true;
  });
})();
