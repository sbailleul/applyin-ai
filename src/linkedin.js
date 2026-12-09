// Walks the LinkedIn profile pages in a visible tab, from the service worker.

import { t } from './i18n.js';

const SECTIONS = [
  ['top', '', 'Header and about'],
  ['list', 'details/experience/', 'Experience'],
  ['list', 'details/education/', 'Education'],
  ['list', 'details/skills/', 'Skills'],
  ['list', 'details/languages/', 'Languages'],
  ['list', 'details/certifications/', 'Licenses and certifications'],
  ['list', 'details/projects/', 'Projects'],
  ['contact', 'overlay/contact-info/', 'Contact details'],
];

/** Turns what the user pasted into the profile address, or throws. */
export function profileUrl(input) {
  const raw = String(input ?? '').trim();
  let url = null;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch { /* unreadable address */ }
  const slug = url?.pathname.match(/^\/in\/([^/]+)/)?.[1];
  if (!slug || !/(^|\.)linkedin\.com$/.test(url.hostname)) {
    throw new Error(t('expectedAddress'));
  }
  return `https://www.linkedin.com/in/${slug}/`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readPage(tabId, url, kind) {
  await chrome.tabs.update(tabId, { url });
  const path = new URL(url).pathname;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    // Fails until the page script is ready: retry.
    const reply = await chrome.tabs.sendMessage(tabId, { type: 'profile:read', kind, path }).catch(() => null);
    if (reply && !reply.wrongPage) return reply;
  }
  return null;
}

/**
 * Returns the profile text, experience apart from the other sections. `returnTabId` gets the focus back
 * at the end.
 */
export async function readProfile(input, returnTabId) {
  const base = profileUrl(input);
  const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
  try {
    const parts = [];
    let links = [];
    let experience = '';
    for (const [kind, path, title] of SECTIONS) {
      const page = await readPage(tab.id, base + path, kind);
      if (kind === 'top') {
        if (!page?.text) throw new Error(t('profileUnreadable'));
        if (!page.own) throw new Error(t('notYourProfile'));
      }
      if (kind === 'contact') links = page?.links ?? [];
      // A section missing from the profile is simply skipped.
      if (!page?.text) continue;
      const part = `## ${title}\n${page.text}`;
      if (title === 'Experience') experience = part.slice(0, 40000);
      else parts.push(part);
    }
    return { url: base, experience, text: parts.join('\n\n').slice(0, 40000), links };
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
    if (returnTabId !== undefined) await chrome.tabs.update(returnTabId, { active: true }).catch(() => {});
  }
}
