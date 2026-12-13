// Goes through recent offers, summarises the new ones and prepares the chosen applications.
import { companyNames, GROUPS, searchUrl, TOGGLES } from '../filters.js';
import { localize, t } from '../i18n.js';
import { rank, salaryOf } from '../ranking.js';
import { currentJobTitle, weightedScore } from '../score.js';

localize();

const $ = (id) => document.getElementById(id);
const say = (text) => { $('status').textContent = text; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// The number of offers is free; this only keeps a search from paging through LinkedIn endlessly.
const MAX_PAGES = 10;
const DEFAULT_MAX = 20;

const store = chrome.storage.local;
let { digest = [], search = {}, profile, sort = 'both' } = await store.get(['digest', 'search', 'profile', 'sort']);
let history = (await store.get('history')).history ?? [];
let { boosts } = await store.get('boosts');
const selected = new Set();
let queue = [];
let busy = false;

async function ask(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) throw new Error(response?.error ?? t('unavailable'));
  return response.data;
}

const save = () => store.set({ digest: digest.slice(0, 100) });
const applied = (item) => history.some((h) => h.key === item.job.key);

// ---- Reading the sites -------------------------------------------------------

async function poll(tabId, message, accept = Boolean) {
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    // Fails until the page script is ready: retry.
    const reply = await chrome.tabs.sendMessage(tabId, message).catch(() => null);
    if (accept(reply)) return reply;
  }
  return null;
}

/** LinkedIn only knows companies by number: its own filter panel is used to pick them. */
async function filterCompanies(tabId, names) {
  const ready = await poll(tabId, { type: 'list:read' });
  const result = ready && await chrome.tabs.sendMessage(tabId, { type: 'list:companies', names }).catch(() => null);
  if (!result?.added.length) {
    // Never read a list that ignores the filter.
    throw new Error(result ? t('companiesNotFound', result.missing.join(', ')) : t('companyFilterFailed'));
  }
  return [t('companiesApplied', result.added.join(', ')),
    result.missing.length ? t('companiesNotFound', result.missing.join(', ')) : ''].filter(Boolean).join(' ');
}

/** Cards never seen, up to `max`, most recent first. */
async function findNew(tabId, options, seen) {
  await chrome.tabs.update(tabId, { url: searchUrl(options) });
  const fresh = new Map();
  const listed = new Set();
  const notes = [];
  const names = options.site === 'linkedin' ? companyNames(options.companies) : [];
  if (names.length) notes.push(await filterCompanies(tabId, names));
  for (let page = 0; page < MAX_PAGES; page++) {
    const reply = await poll(tabId, { type: 'list:read' }, (r) => r && (page === 0 || r.cards.some((c) => !listed.has(c.key))));
    if (!reply) {
      if (page === 0) throw new Error(t('listUnreadable'));
      break;
    }
    if (page === 0 && reply.similar) notes.push(t('similarResults'));
    for (const card of reply.cards) {
      listed.add(card.key);
      const known = seen[card.key] || card.viewed || card.applied
        || history.some((h) => h.key === card.key) || digest.some((d) => d.job.key === card.key);
      if (!known) fresh.set(card.key, card);
    }
    if (fresh.size >= options.max) break;
    if (!(await chrome.tabs.sendMessage(tabId, { type: 'list:next' }).catch(() => false))) break;
  }
  const ages = [...fresh.values()].map((c) => c.age).filter((a) => a !== null).sort((a, b) => a - b);
  const typical = ages[Math.floor(ages.length / 2)] ?? 0; // age not shown
  const cards = [...fresh.values()].sort((a, b) => (a.age ?? typical) - (b.age ?? typical)).slice(0, options.max);
  return { cards, listed: listed.size, notes };
}

async function readOffers(options) {
  const { seen = {} } = await store.get('seen');
  const here = await chrome.tabs.getCurrent();
  const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
  // In this tab the panel must neither show nor count the offers as seen.
  await chrome.storage.session.set({ scanTab: tab.id });
  const found = await findNew(tab.id, options, seen);
  let read = 0;
  for (const card of found.cards) {
    say(t('readingOffers', read + 1, found.cards.length));
    await sleep(1000 + Math.random() * 1500);
    await chrome.tabs.update(tab.id, { url: card.url });
    const job = await poll(tab.id, { type: 'offer:read', key: card.key });
    if (!job) continue;
    read++;
    const { age, easy, salary } = card;
    digest.unshift({ job: { ...job, url: card.url }, age, easy, cardSalary: salary, foundAt: Date.now() });
    await save();
    await ask({ type: 'seen', key: card.key });
  }
  await chrome.tabs.remove(tab.id).catch(() => {});
  await chrome.storage.session.remove('scanTab');
  await chrome.tabs.update(here.id, { active: true });
  return { read, listed: found.listed, unreadable: found.cards.length - read, notes: found.notes };
}

async function summarize() {
  const waiting = digest.filter((item) => item.score === undefined);
  for (const [i, item] of waiting.entries()) {
    say(t('summarising', i + 1, waiting.length));
    try {
      const { salaryQuote, ...result } = await ask({ type: 'digest', job: item.job });
      Object.assign(item, result, { salary: salaryOf(item.cardSalary, salaryQuote, item.job.description), error: '' });
    } catch (error) {
      item.error = error.message;
    }
    await save();
    render();
  }
}

async function scan(options) {
  busy = true;
  $('scan').disabled = true;
  render();
  try {
    await ask({ type: 'models' }); // no point browsing the site if LM Studio is stopped
    say(t('readingList'));
    const { read, listed, unreadable, notes } = await readOffers(options);
    render();
    await summarize();
    const failed = unreadable ? ` ${t('unreadableCount', unreadable)}` : '';
    say([(read ? t('newOffers', read, listed) : t('noNewOffer', listed)) + failed, ...notes].join(' '));
  } catch (error) {
    await chrome.storage.session.remove('scanTab');
    say(error.message);
  } finally {
    busy = false;
    $('scan').disabled = false;
    render();
  }
}

// ---- Display ------------------------------------------------------------------

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

const ago = (minutes) => (minutes === null || minutes === undefined ? ''
  : minutes < 60 ? t('minutesAgo', minutes) : minutes < 1440 ? t('hoursAgo', Math.round(minutes / 60))
  : t('daysAgo', Math.round(minutes / 1440)));

function salaryLabel({ salary }) {
  if (!salary?.text) return t('noPay');
  const k = (n) => Math.round(n / 1000);
  if (!salary.min) return salary.text;
  const range = salary.min === salary.max ? `${k(salary.min)}` : `${k(salary.min)} – ${k(salary.max)}`;
  return t('payPerYear', range, salary.text.slice(0, 80));
}

function offer(item) {
  const { job } = item;
  const done = applied(item);
  const box = el('input', { type: 'checkbox', checked: selected.has(job.key), disabled: done });
  box.setAttribute('aria-label', t('selectOffer', job.title));
  box.addEventListener('change', () => {
    if (box.checked) selected.add(job.key);
    else selected.delete(job.key);
    queue = [];
    updateBar();
  });
  return el('article', {},
    box,
    el('div', { className: 'score', textContent: item.score ?? '…', title: item.verdict ?? '' }),
    el('div', {},
      el('h3', {}, el('a', { href: job.url, target: '_blank', rel: 'noreferrer', textContent: job.title })),
      el('p', { className: 'meta', textContent: [job.company, job.location, ago(item.age)].filter(Boolean).join(' · ') }),
      el('p', { className: item.salary?.text ? 'salary' : 'meta', textContent: salaryLabel(item) }),
      item.summary && el('p', { textContent: item.summary }),
      item.missing?.length && el('p', { className: 'meta', textContent: t('gapsList', item.missing.join(', ')) }),
      item.error && el('p', { className: 'error', textContent: item.error }),
      el('p', {},
        done && el('span', { className: 'badge', textContent: t('applicationSent') }),
        !done && item.easy && el('span', { className: 'badge', textContent: t('easyApply') }),
        ' ',
        el('button', { className: 'link', textContent: t('remove'), disabled: busy, onclick: async () => {
          digest = digest.filter((d) => d !== item);
          selected.delete(job.key);
          await save();
          render();
        } }))));
}

/** Applies the current weights to the ratings already obtained, without asking the model again. */
function reweigh() {
  for (const item of digest) if (item.parts) item.score = weightedScore(item, boosts).score;
}

function render() {
  reweigh();
  $('offers').replaceChildren(...rank(digest, sort).map(offer));
  $('clear').disabled = busy;
  updateBar();
}

// ---- Applications -------------------------------------------------------------

function updateBar() {
  const left = queue.length;
  $('apply').disabled = busy || (!selected.size && !left);
  $('apply').textContent = left ? t('nextApplication', left)
    : selected.size ? t('applySelectionCount', selected.size) : t('applySelection');
}

/** Opens one offer at a time: the CV is tailored by itself, reviewing and sending stay yours. */
async function openNext() {
  if (!queue.length) {
    queue = rank(digest, sort).filter((d) => selected.has(d.job.key) && !applied(d));
  }
  const item = queue.shift();
  if (!item) return;
  selected.delete(item.job.key);
  const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
  await chrome.storage.session.set({ [`autoTailor:${tab.id}`]: item.job.key });
  await chrome.tabs.update(tab.id, { url: item.job.url });
  say(t('opened', item.job.title, item.job.company));
  render();
}

// ---- Start-up -------------------------------------------------------------------

$('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('apply').addEventListener('click', openNext);
$('sort').value = sort;
$('sort').addEventListener('change', async () => {
  sort = $('sort').value;
  await store.set({ sort });
  render();
});
$('clear').addEventListener('click', async () => {
  digest = [];
  selected.clear();
  queue = [];
  await save();
  render();
});

$('site').value = search.site ?? 'linkedin';
const suggested = currentJobTitle(profile);
// The profile headline used to be the default: it was not a choice of yours.
$('keywords').value = (search.keywords !== profile?.headline && search.keywords) || suggested;
$('place').value = search.place ?? profile?.city ?? '';
$('days').value = search.days ?? 1;

// ---- LinkedIn filters ---------------------------------------------------------

function checkBox(value, key, checked, name) {
  const input = el('input', { type: 'checkbox', name, value, checked });
  return el('label', {}, input, ` ${t(key)}`);
}

const saved = search.filters ?? {};
$('filterBoxes').append(
  el('fieldset', {}, ...TOGGLES.map(([id, , key]) => checkBox(id, key, Boolean(saved[id]), 'toggle'))),
  ...GROUPS.map(([id, , title, options]) => el('fieldset', {}, el('legend', { textContent: t(title) }),
    ...options.map(([code, key]) => checkBox(code, key, Boolean(saved[id]?.includes(code)), id)))));
$('companies').value = search.companies ?? '';

const ticked = (name) => [...document.querySelectorAll(`#filterBoxes input[name="${name}"]:checked`)].map((i) => i.value);
const readFilters = () => ({
  ...Object.fromEntries(ticked('toggle').map((id) => [id, true])),
  ...Object.fromEntries(GROUPS.map(([id]) => [id, ticked(id)]).filter(([, codes]) => codes.length)),
});

function showFilterCount() {
  const count = document.querySelectorAll('#filterBoxes input:checked').length + (companyNames($('companies').value).length ? 1 : 0);
  $('filterCount').textContent = count ? `(${count})` : '';
}
$('filters').addEventListener('input', showFilterCount);
$('resetFilters').addEventListener('click', () => {
  for (const input of document.querySelectorAll('#filterBoxes input')) input.checked = false;
  $('companies').value = '';
  showFilterCount();
});
const showFilters = () => { $('filters').hidden = $('site').value !== 'linkedin'; };
$('site').addEventListener('change', showFilters);
showFilters();
showFilterCount();

$('max').value = search.max ?? DEFAULT_MAX;
$('search').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  search = { site: $('site').value, keywords: $('keywords').value.trim(), place: $('place').value.trim(),
    days: Number($('days').value), max: Math.max(1, Math.floor(Number($('max').value)) || DEFAULT_MAX), filters: readFilters(), companies: $('companies').value.trim() };
  // The job title is only remembered if edited: otherwise it keeps following the profile.
  await store.set({ search: { ...search, keywords: search.keywords === suggested ? '' : search.keywords } });
  scan(search);
});

chrome.storage.onChanged.addListener((changes) => {
  if (changes.history) history = changes.history.newValue ?? [];
  if (changes.boosts) boosts = changes.boosts.newValue;
  if (changes.history || changes.boosts) render();
});

if (!profile) say(t('fillProfileFirst'));
render();
