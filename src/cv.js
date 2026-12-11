// Merges the model's proposal into the profile, then renders the PDF.
import { buildPdf } from './pdf.js';
import { t } from './i18n.js';
import { linksOf } from './links.js';
import { localizeDate, titlesFor } from './titles.js';

/** Whether the offer names a skill: "React.js" is found as "React", "Java" is not found in "JavaScript". */
function mentions(text, skill) {
  const names = [skill, skill.replace(/\s*\(.*?\)/g, ''), skill.match(/\((.+?)\)/)?.[1], skill.replace(/\.js$/i, '')];
  return names.some((name) => {
    const wanted = name?.trim();
    if (!wanted) return false;
    const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // One or two letters ("C", "R", "Go") are only recognised with the same capitals.
    const short = wanted.length <= 2;
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}+#${short ? "'’" : ''}])`, short ? 'u' : 'iu').test(text);
  });
}

/**
 * The skills of the profile, most relevant to the offer first: those the offer names, then the others,
 * each group in the order proposed by the model. Skills the model forgot come last; unknown ones are ignored.
 */
export function orderSkills(skills, ranked, offer = {}) {
  const key = (skill) => skill.trim().toLowerCase();
  const position = new Map();
  ranked.forEach((skill, i) => { if (!position.has(key(skill))) position.set(key(skill), i); });
  const text = `${offer.title ?? ''}\n${offer.description ?? ''}`;
  const entries = skills.map((skill) => ({ skill, named: mentions(text, skill), at: position.get(key(skill)) ?? ranked.length }));
  return entries.sort((a, b) => b.named - a.named || a.at - b.at).map((e) => e.skill);
}

export const DEFAULT_MAX_SKILLS = 6;

/** The first `count` skills; all of them when the user emptied the setting (0). */
export const shownSkills = (skills = [], count = DEFAULT_MAX_SKILLS) => (count > 0 ? skills.slice(0, count) : skills);

/**
 * The model only provides rewording and an order for the skills. Identity, employers, job titles,
 * dates and education always come from the profile, and no unknown skill is accepted. Skills and
 * experiences can only be left out when the user asked for it.
 */
export function mergeTailored(profile, tailored, offer, maxSkills) {
  const rewritten = new Map(tailored.experiences.map((e) => [e.id, e.bullets]));
  const key = (skill) => skill.trim().toLowerCase();
  const hiddenSkills = new Set((tailored.hiddenSkills ?? []).map(key));
  const skills = (profile.skills ?? []).filter((skill) => !hiddenSkills.has(key(skill)));
  const hidden = new Set(tailored.hiddenExperiences ?? []);
  return {
    ...profile,
    language: tailored.language,
    headline: tailored.headline || profile.headline,
    summary: tailored.summary || profile.summary,
    skills: shownSkills(orderSkills(skills, tailored.skills, offer), maxSkills),
    // In the original order.
    experiences: (profile.experiences ?? []).map((exp, id) => ({
      ...exp,
      bullets: rewritten.get(id)?.length ? rewritten.get(id) : exp.bullets,
    })).filter((_, id) => !hidden.has(id)),
  };
}

/**
 * Everything of a CV that reads differently from one language to another. Names of people,
 * employers, schools and places are not in this list, so they cannot be changed.
 */
export function translatable(cv) {
  return [...new Set([
    ...(cv.experiences ?? []).flatMap((e) => [e.title, ...(e.bullets ?? [])]),
    ...(cv.education ?? []).map((e) => e.degree),
    ...(cv.languages ?? []),
    ...(cv.skills ?? []),
  ].filter(Boolean))];
}

/** Applies translations (original text → translated text). Dates are translated by the code itself. */
export function translateCv(cv, translations) {
  const bulletTexts = (text) => translations.get(text)?.trim() || text;
  const translated = new Map();
  // Job titles, degrees, languages and skills are listed to the user, one by one.
  const listed = (text) => {
    const to = bulletTexts(text);
    if (to !== text) translated.set(text, to);
    return to;
  };
  const date = (text) => localizeDate(text, cv.language);
  const result = {
    ...cv,
    skills: (cv.skills ?? []).map(listed),
    experiences: (cv.experiences ?? []).map((e) => ({
      ...e, title: listed(e.title), start: date(e.start), end: date(e.end), bullets: (e.bullets ?? []).map(bulletTexts),
    })),
    education: (cv.education ?? []).map((e) => ({ ...e, degree: listed(e.degree), start: date(e.start), end: date(e.end) })),
    languages: (cv.languages ?? []).map(listed),
  };
  return { ...result, translated: [...translated] };
}

/** What actually changed, computed by comparing both CVs: the model's word is not taken for it. */
export function describeChanges(before, after, hiddenExperiences = []) {
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const changes = [];
  if (!same(before.headline, after.headline)) changes.push(t('changeHeadline', after.headline));
  if (!same(before.summary, after.summary)) changes.push(t('changeSummary'));
  const original = new Map((after.translated ?? []).map(([from, to]) => [to, from]));
  const skills = (after.skills ?? []).map((s) => original.get(s) ?? s);
  const removed = (before.skills ?? []).filter((s) => !skills.includes(s));
  if (removed.length) changes.push(t('changeSkillsRemoved', removed.join(', ')));
  const kept = (before.skills ?? []).filter((s) => !removed.includes(s));
  if (!same(kept, skills)) changes.push(t('changeSkillsReordered'));
  const name = (exp) => [exp.title, exp.company].filter(Boolean).join(' — ');
  const left = (before.experiences ?? []).filter((_, id) => !hiddenExperiences.includes(id));
  const dropped = (before.experiences ?? []).filter((_, id) => hiddenExperiences.includes(id));
  if (dropped.length) changes.push(t('changeExperiencesRemoved', dropped.map(name).join(', ')));
  left.forEach((exp, i) => {
    const bullets = after.experiences[i].bullets;
    if (same(exp.bullets, bullets)) return;
    const reordered = same([...(exp.bullets ?? [])].sort(), [...(bullets ?? [])].sort());
    changes.push(t(reordered ? 'changeBulletsReordered' : 'changeBulletsReworded', name(exp)));
  });
  for (const [from, to] of after.translated ?? []) changes.push(t('changeTranslated', from, to));
  return changes.length ? changes : [t('changeNone')];
}

const period = (a, b) => [a, b].filter(Boolean).join(' – ');

export function cvBlocks(cv) {
  const titles = titlesFor(cv);
  const blocks = [
    { type: 'name', text: `${cv.firstName ?? ''} ${cv.lastName ?? ''}`.trim() },
    { type: 'headline', text: cv.headline },
    { type: 'contact', text: [cv.email, cv.phone, cv.city].filter(Boolean).join('  •  ') },
    { type: 'contact', text: linksOf(cv).map((link) => link.label).join('  •  ') },
  ];
  const section = (title, content) => {
    if (content.length) blocks.push({ type: 'section', text: title }, ...content);
  };
  section(titles.profile, cv.summary ? [{ type: 'text', text: cv.summary }] : []);
  section(titles.skills, cv.skills?.length ? [{ type: 'text', text: cv.skills.join(', ') }] : []);
  section(titles.experience, (cv.experiences ?? []).flatMap((e) => [
    { type: 'title', text: [e.title, e.company].filter(Boolean).join(' — ') },
    { type: 'meta', text: [period(e.start, e.end), e.location].filter(Boolean).join('  •  ') },
    ...(e.bullets ?? []).map((text) => ({ type: 'bullet', text })),
  ]));
  section(titles.education, (cv.education ?? []).flatMap((e) => [
    { type: 'title', text: [e.degree, e.school].filter(Boolean).join(' — ') },
    { type: 'meta', text: period(e.start, e.end) },
  ]));
  section(titles.languages, cv.languages?.length ? [{ type: 'text', text: cv.languages.join(', ') }] : []);
  return blocks.filter((b) => b.text);
}

export function renderCv(cv, design, now = new Date()) {
  const blocks = cvBlocks(cv);
  const slug = `${cv.firstName ?? ''}-${cv.lastName ?? ''}`
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const two = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-` +
    `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  return {
    fileName: `CV-${slug || 'candidate'}-${stamp}.pdf`,
    pdfBase64: btoa(buildPdf(cv, design)),
    text: blocks.map((b) => (b.type === 'bullet' ? `• ${b.text}` : b.type === 'section' ? `\n${b.text.toUpperCase()}` : b.text)).join('\n'),
  };
}
