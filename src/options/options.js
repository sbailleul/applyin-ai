import { localize, t } from '../i18n.js';
import { DEFAULT_MAX_SKILLS, shownSkills } from '../cv.js';
import { buildPdf, DEFAULT_DESIGN, DESIGNS } from '../pdf.js';
import { BOOST_LEVELS, experienceId, skillId } from '../score.js';

localize();

const $ = (id) => document.getElementById(id);
const say = (text) => { $('status').textContent = text; };

const EMPTY_PROFILE = {
  firstName: '', lastName: '', email: '', phone: '', city: '', linkedin: '', website: '', links: [], headline: '', summary: '',
  skills: [],
  experiences: [{ title: '', company: '', location: '', start: '', end: '', bullets: [] }],
  education: [{ degree: '', school: '', start: '', end: '' }],
  languages: [],
};

const stored = await chrome.storage.local.get(['model', 'autoScore', 'profile', 'history', 'design', 'boosts', 'maxSkills']);
if (stored.model) $('model').add(new Option(stored.model));
$('autoScore').checked = stored.autoScore ?? true;
$('profile').value = JSON.stringify(stored.profile ?? EMPTY_PROFILE, null, 2);
for (const entry of stored.history ?? []) {
  const item = document.createElement('li');
  item.textContent = `${new Date(entry.sentAt).toLocaleDateString(t('locale'))} — ${entry.title}, ${entry.company}`;
  $('history').append(item);
}

const saveSettings = () => chrome.storage.local.set({
  model: $('model').value, autoScore: $('autoScore').checked,
});

async function ask(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response.ok) throw new Error(response.error);
  return response.data;
}

async function showModels() {
  try {
    const models = await ask({ type: 'models' });
    const chosen = models.includes(stored.model) ? stored.model : models[0];
    $('model').replaceChildren(...models.map((name) => new Option(name)));
    if (chosen) $('model').value = chosen;
    $('server').textContent = models.length
      ? t('serverOk', models.length)
      : t('serverEmpty');
  } catch (error) {
    $('server').textContent = error.message;
  }
}
showModels();

$('save').addEventListener('click', async () => {
  await saveSettings();
  let profile;
  try {
    profile = JSON.parse($('profile').value);
  } catch (error) {
    say(t('invalidJson', error.message));
    return;
  }
  if (!profile.firstName || !profile.lastName || !profile.email) {
    say(t('requiredFields'));
    return;
  }
  for (const field of ['skills', 'experiences', 'education', 'languages']) {
    if (!Array.isArray(profile[field])) {
      say(t('mustBeList', field));
      return;
    }
  }
  await chrome.storage.local.set({ profile });
  say(t('saved'));
});

$('linkedinUrl').value = stored.profile?.linkedin ?? '';

$('importLinkedIn').addEventListener('click', async () => {
  await saveSettings();
  $('importLinkedIn').disabled = true;
  say(t('readingLinkedIn'));
  try {
    const data = await ask({ type: 'importLinkedIn', url: $('linkedinUrl').value });
    $('profile').value = JSON.stringify(keepContacts(data), null, 2);
    say(t('profileImported'));
  } catch (error) {
    say(t('importFailed', error.message));
  } finally {
    $('importLinkedIn').disabled = false;
  }
});

/** An import must not erase contact details already typed in. */
function keepContacts(imported) {
  let current = {};
  try {
    current = JSON.parse($('profile').value);
  } catch { /* invalid editor content: nothing to keep */ }
  for (const field of ['firstName', 'lastName', 'email', 'phone', 'city', 'linkedin', 'website', 'links']) {
    if (!imported[field]?.length && current[field]?.length) imported[field] = current[field];
  }
  return imported;
}

$('importText').addEventListener('click', async () => {
  await saveSettings();
  $('importText').disabled = true;
  say(t('readingCv'));
  try {
    const text = $('cvText').value.trim();
    if (text.length < 100) throw new Error(t('textTooShort'));
    const data = await ask({ type: 'importCv', text });
    $('profile').value = JSON.stringify(keepContacts(data), null, 2);
    say(t('cvImported'));
  } catch (error) {
    say(t('importFailed', error.message));
  } finally {
    $('importText').disabled = false;
  }
});

let design = DESIGNS[stored.design] ? stored.design : DEFAULT_DESIGN;
for (const id of Object.keys(DESIGNS)) {
  const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'design', value: id, checked: id === design });
  radio.addEventListener('change', async () => {
    design = id;
    await chrome.storage.local.set({ design });
    say(t('designSaved'));
  });
  const image = Object.assign(document.createElement('img'), { src: `designs/${id}.png`, alt: '' });
  const card = document.createElement('label');
  card.append(image, radio, ` ${t(`design_${id}`)}`);
  $('designs').append(card);
}

let maxSkills = stored.maxSkills ?? DEFAULT_MAX_SKILLS;
$('maxSkills').value = maxSkills || '';
$('maxSkills').addEventListener('change', async () => {
  // Empty, zero or nonsense: every skill is shown.
  maxSkills = Math.max(0, Math.floor(Number($('maxSkills').value)) || 0);
  $('maxSkills').value = maxSkills || '';
  await chrome.storage.local.set({ maxSkills });
  say(t('maxSkillsSaved'));
});

$('preview').addEventListener('click', () => {
  let profile;
  try {
    profile = JSON.parse($('profile').value);
  } catch (error) {
    say(t('previewFailed', error.message));
    return;
  }
  const bytes = Uint8Array.from(buildPdf({ ...profile, skills: shownSkills(profile.skills, maxSkills), language: t('locale') }, design), (c) => c.charCodeAt(0));
  window.open(URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })));
});

$('generateCv').addEventListener('click', async () => {
  await saveSettings();
  $('generateCv').disabled = true;
  $('generated').hidden = true;
  say(t('generatingCv'));
  try {
    const cv = await ask({ type: 'promptCv', prompt: $('cvPrompt').value });
    const bytes = Uint8Array.from(atob(cv.pdfBase64), (c) => c.charCodeAt(0));
    URL.revokeObjectURL($('downloadCv').href);
    Object.assign($('downloadCv'), {
      href: URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })), download: cv.fileName,
    });
    $('generatedChanges').replaceChildren(...cv.changes.map((change) =>
      Object.assign(document.createElement('li'), { textContent: change })));
    $('generatedText').textContent = cv.text;
    $('generated').hidden = false;
    say(t('cvGenerated'));
  } catch (error) {
    say(t('generationFailed', error.message));
  } finally {
    $('generateCv').disabled = false;
  }
});

let boosts = stored.boosts ?? {};
let savedProfile = stored.profile;

function boostRow(id, label) {
  const select = document.createElement('select');
  select.append(...BOOST_LEVELS.map(([level, name]) => new Option(name, level)));
  select.value = boosts[id] ?? 1;
  select.dataset.id = id;
  select.addEventListener('change', async () => {
    if (select.value === '1') delete boosts[id];
    else boosts[id] = Number(select.value);
    await chrome.storage.local.set({ boosts });
    say(t('weightSaved'));
  });
  const row = document.createElement('label');
  row.append(label, select);
  return row;
}

/** The lists come from the saved profile. */
function showBoosts(profile) {
  const experiences = (profile?.experiences ?? []).filter((e) => e.title);
  $('boostExperiences').replaceChildren(...experiences.map((e) =>
    boostRow(experienceId(e), [e.title, e.company, e.start].filter(Boolean).join(' — '))));
  $('boostSkills').replaceChildren(...(profile?.skills ?? []).map((skill) => boostRow(skillId(skill), skill)));
  if (!experiences.length) $('boostExperiences').textContent = t('saveProfileFirst');
}

$('resetBoosts').addEventListener('click', async () => {
  boosts = {};
  await chrome.storage.local.set({ boosts });
  showBoosts(savedProfile);
  say(t('weightsReset'));
});

showBoosts(savedProfile);
chrome.storage.onChanged.addListener((changes) => {
  if (!changes.profile) return;
  savedProfile = changes.profile.newValue;
  showBoosts(savedProfile);
});
