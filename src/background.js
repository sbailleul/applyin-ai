import { t } from './i18n.js';
import { askModel, listModels, PROMPTS, SCHEMAS } from './llm.js';
import { DEFAULT_MAX_SKILLS, describeChanges, mergeTailored, renderCv, translatable, translateCv } from './cv.js';
import { readProfile } from './linkedin.js';
import { evidenceOf, partsOf, splitRecent, weightedScore } from './score.js';

const PENDING_TTL = 30 * 60 * 1000;

// Scripts injected into web pages can never read the profile.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
// Earlier versions stored an API key that is no longer used.
chrome.runtime.onInstalled.addListener(() => chrome.storage.local.remove(['apiKey', 'weights']));
chrome.action.onClicked.addListener(async () => {
  if ((await settings()).profile) await openJobs();
  else await chrome.runtime.openOptionsPage();
});

async function openJobs() {
  const url = chrome.runtime.getURL('src/jobs/jobs.html');
  const [open] = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [url] });
  if (open) await chrome.tabs.update(open.tabId, { active: true });
  else await chrome.tabs.create({ url });
}

/** Remembers offers already seen, so that only new ones are summarised. */
async function markSeen(key) {
  const { seen = {} } = await chrome.storage.local.get('seen');
  seen[key] = Date.now();
  const kept = Object.entries(seen).sort((a, b) => b[1] - a[1]).slice(0, 3000);
  await chrome.storage.local.set({ seen: Object.fromEntries(kept) });
}

async function settings() {
  const { model, profile, design, boosts, maxSkills = DEFAULT_MAX_SKILLS, autoScore = true } =
    await chrome.storage.local.get(['model', 'profile', 'design', 'boosts', 'maxSkills', 'autoScore']);
  return { model, profile, design, boosts, maxSkills, autoScore };
}

async function requireSetup() {
  const s = await settings();
  if (!s.profile) throw new Error(t('fillProfileFirst'));
  return s;
}

const jobText = (job) =>
  `<offer>\nTitle: ${job.title}\nCompany: ${job.company}\nLocation: ${job.location}\n\n${job.description}\n</offer>`;
// Contact details are useless for scoring and tailoring: they are not sent to the model.
const withoutContacts = ({ firstName, lastName, email, phone, linkedin, website, links, ...rest }) => rest;
const wrapProfile = (data) => `<profile>\n${JSON.stringify(data)}\n</profile>`;
const profileText = (profile) => {
  const rest = withoutContacts(profile);
  return wrapProfile({ ...rest, experiences: (rest.experiences ?? []).map((e, id) => ({ id, ...e })) });
};
const scoringText = (profile) => {
  const { experiences, ...rest } = withoutContacts(profile);
  const { recent, older } = splitRecent((experiences ?? []).map((e, id) => ({ id, ...e })));
  return wrapProfile({ ...rest, recentExperiences: recent, olderExperiences: older });
};

// The model's ratings are cached without the weights, so that a settings change applies at once.
const rated = ({ verdict, matched, missing, ...notes }, profile) =>
  ({ verdict, matched, missing, parts: partsOf(notes, profile), evidence: evidenceOf(notes, profile) });
const weigh = (rating, { boosts }) => ({ ...rating, ...weightedScore(rating, boosts) });

// Verdicts and summaries are written in the language of the interface.
const forReader = (prompt) => prompt.replaceAll('{reader}', t('modelLanguage'));
const scoreKey = (model, profile, job) => cacheKey(model, t('modelLanguage'), profile, job.title, job.company, job.description);

async function cacheKey(...parts) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts)));
  return `score:${[...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Translates the CV into the language of the offer, in small batches that a local model handles well. */
async function translate(model, cv) {
  const target = new Intl.DisplayNames(['en'], { type: 'language' }).of(cv.language);
  const texts = translatable(cv);
  const translations = new Map();
  for (let start = 0; start < texts.length; start += 30) {
    const batch = texts.slice(start, start + 30).map((text, i) => ({ id: start + i, text }));
    const answer = await askModel({
      model, system: PROMPTS.translate.replaceAll('{target}', target), schema: SCHEMAS.translate,
      content: `<texts>\n${JSON.stringify(batch)}\n</texts>`,
    });
    for (const { id, text } of answer.translations) if (texts[id]) translations.set(texts[id], text);
  }
  return translateCv(cv, translations);
}

const handlers = {
  async status({ key }, sender) {
    const s = await settings();
    const queued = `autoTailor:${sender.tab?.id}`;
    const session = await chrome.storage.session.get(['scanTab', queued]);
    // Automatic reading tab: the user has not seen this offer.
    const scanning = session.scanTab !== undefined && session.scanTab === sender.tab?.id;
    if (!scanning && key) await markSeen(key);
    const tailor = Boolean(key) && session[queued] === key;
    if (tailor) await chrome.storage.session.remove(queued);
    return { ready: Boolean(s.profile), autoScore: s.autoScore, scanning, tailor };
  },

  async seen({ key }) {
    await markSeen(key);
  },

  async digest({ job }) {
    const setup = await requireSetup();
    const { model, profile } = setup;
    const { summary, salaryQuote, ...answer } = await askModel({
      model, system: forReader(PROMPTS.digest), schema: SCHEMAS.digest,
      content: `${scoringText(profile)}\n\n${jobText(job)}`,
    });
    const rating = rated(answer, profile);
    // The offer panel will show the same score without computing it again.
    await chrome.storage.session.set({ [await scoreKey(model, profile, job)]: rating });
    return { summary, salaryQuote, ...weigh(rating, setup) };
  },

  async openJobs() {
    await openJobs();
  },

  async score({ job }) {
    const setup = await requireSetup();
    const { model, profile } = setup;
    const key = await scoreKey(model, profile, job);
    const cached = (await chrome.storage.session.get(key))[key];
    if (cached) return weigh(cached, setup);
    const answer = await askModel({
      model, system: forReader(PROMPTS.score), schema: SCHEMAS.score,
      content: `${scoringText(profile)}\n\n${jobText(job)}`,
    });
    const rating = rated(answer, profile);
    await chrome.storage.session.set({ [key]: rating });
    return weigh(rating, setup);
  },

  async tailor({ job }) {
    const { model, profile, design, maxSkills } = await requireSetup();
    const tailored = await askModel({
      model, system: PROMPTS.tailor, schema: SCHEMAS.tailor,
      content: `${profileText(profile)}\n\n${jobText(job)}`,
    });
    let cv = mergeTailored(profile, tailored, job, maxSkills);
    if (tailored.language !== tailored.profileLanguage) cv = await translate(model, cv);
    return { ...renderCv(cv, design), changes: describeChanges(profile, cv) };
  },

  // A CV with no job offer: the user describes what they want.
  async promptCv({ prompt }) {
    const { model, profile, design, maxSkills } = await requireSetup();
    const request = String(prompt ?? '').trim().slice(0, 4000);
    if (!request) throw new Error(t('promptEmpty'));
    const answer = await askModel({
      model, system: PROMPTS.fromPrompt, schema: SCHEMAS.fromPrompt,
      content: `${profileText(profile)}\n\n<request>\n${request}\n</request>`,
    });
    let cv = mergeTailored(profile, answer, { description: request }, maxSkills);
    if (answer.language !== answer.profileLanguage) cv = await translate(model, cv);
    return { ...renderCv(cv, design), changes: describeChanges(profile, cv, answer.hiddenExperiences) };
  },

  async models() {
    return listModels();
  },

  async importCv({ text }) {
    const { model } = await settings();
    return askModel({
      model, system: PROMPTS.profile, schema: SCHEMAS.profile,
      content: `<cv>\n${text.slice(0, 40000)}\n</cv>`,
    });
  },

  async importLinkedIn({ url }, sender) {
    const { model } = await settings();
    await listModels(); // no point reading the profile if LM Studio is stopped
    const profile = await readProfile(url, sender.tab?.id);
    const transcribe = (text, schema) => askModel({
      model, system: PROMPTS.linkedin, schema, content: `<linkedin>\n${text}\n</linkedin>`,
    });
    // Experience goes alone: in the middle of the whole profile, the model drops positions.
    const { experiences } = profile.experience
      ? await transcribe(profile.experience, SCHEMAS.profile) : { experiences: [] };
    const result = { ...await transcribe(profile.text, SCHEMAS.profileWithoutExperience), experiences };
    // The addresses come from the links of the page: the model only sees their shortened text.
    const [website, ...links] = profile.links;
    return { ...result, ...(website && { website, links }), linkedin: profile.url };
  },

  // Application in progress: tied to the tab that started it (or to the tab it opens).
  async 'pending:set'({ job, cv }, sender) {
    const { profile } = await requireSetup();
    const { firstName, lastName, email, phone, city, linkedin, website } = profile;
    const pending = {
      job, fileName: cv.fileName, pdfBase64: cv.pdfBase64, attached: false, createdAt: Date.now(),
      contact: { firstName, lastName, email, phone, city, linkedin, website },
    };
    await chrome.storage.session.set({ [`pending:${sender.tab.id}`]: pending });
    return pending;
  },

  async 'pending:get'(_, sender) {
    return (await findPending(sender))?.pending ?? null;
  },

  async 'pending:attached'({ value }, sender) {
    const found = await findPending(sender);
    if (found) await chrome.storage.session.set({ [found.key]: { ...found.pending, attached: Boolean(value) } });
  },

  async 'pending:done'({ sent }, sender) {
    const found = await findPending(sender);
    if (!found) return;
    await chrome.storage.session.remove(found.key);
    if (!sent) return;
    const { history = [] } = await chrome.storage.local.get('history');
    const { key, title, company, url } = found.pending.job;
    history.unshift({ key, title, company, url, sentAt: new Date().toISOString() });
    await chrome.storage.local.set({ history: history.slice(0, 200) });
  },

  async openOptions() {
    await chrome.runtime.openOptionsPage();
  },
};

async function findPending(sender) {
  for (const id of [sender.tab?.id, sender.tab?.openerTabId]) {
    if (id === undefined) continue;
    const key = `pending:${id}`;
    const pending = (await chrome.storage.session.get(key))[key];
    if (pending && Date.now() - pending.createdAt < PENDING_TTL) return { key, pending };
  }
  return null;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = handlers[message?.type];
  if (sender.id !== chrome.runtime.id || !handler) return false;
  // Profile imports, digests and CVs from a prompt are reserved to extension pages.
  if (/^(import|digest|seen|promptCv)/.test(message.type) && !sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  handler(message, sender).then(
    (data) => sendResponse({ ok: true, data }),
    (error) => sendResponse({ ok: false, error: error.message }),
  );
  return true;
});
