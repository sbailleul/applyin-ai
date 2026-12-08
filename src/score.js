// Score weighting: the three most recent experiences count for 70 %.
import { t } from './i18n.js';

const RECENT_COUNT = 3;

const PART_WEIGHTS = { recent: 70, skills: 20, older: 5, education: 5 };

const MONTHS = [/\bjan/, /\bfe/, /\bmar/, /\b(avr|apr)/, /\b(mai|may)/, /\b(juin|jun)/,
  /\b(juil|jul)/, /\b(aou|aug)/, /\bsep/, /\boct/, /\bnov/, /\bdec/];

/** Comparable date (in months) read from free text: "mars 2022", "03/2022", "present". */
function when(text) {
  const value = String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (/aujourd|present|actuel|en cours|current|\bnow\b|ce jour/.test(value)) return Infinity;
  const year = value.match(/(19|20)\d\d/);
  if (!year) return null;
  const numeric = value.match(/\b(0?[1-9]|1[0-2])[/.-](19|20)\d\d/);
  const month = numeric ? Number(numeric[1]) - 1 : MONTHS.findIndex((m) => m.test(value));
  return Number(year[0]) * 12 + Math.max(0, month);
}

/** Splits the last three experiences from the others, whatever the order of the profile. */
export function splitRecent(experiences = []) {
  const dated = experiences.map((exp) => ({ exp, end: when(exp.end) ?? when(exp.start) ?? -1, start: when(exp.start) ?? -1 }));
  // With equal or missing dates, the order of the profile is kept.
  const compare = (a, b) => (a === b ? 0 : b > a ? 1 : -1);
  dated.sort((a, b) => compare(a.end, b.end) || compare(a.start, b.start));
  const sorted = dated.map((d) => d.exp);
  return { recent: sorted.slice(0, RECENT_COUNT), older: sorted.slice(RECENT_COUNT) };
}

const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));

/** The model's ratings per part of the profile; null for an empty part, which then does not count. */
export function partsOf(answer, profile) {
  const { recent, older } = splitRecent(profile.experiences);
  const filled = { recent: recent.length, skills: profile.skills?.length, older: older.length,
    education: (profile.education?.length ?? 0) + (profile.languages?.length ?? 0) };
  // The skills rating is computed: share of the requested skills found in your list.
  const known = new Set((profile.skills ?? []).map((skill) => skill.trim().toLowerCase()));
  const needs = answer.skillNeeds ?? [];
  const covered = needs.filter((n) => known.has(n.skill.trim().toLowerCase())).length;
  if (!needs.length) filled.skills = 0; // the offer mentions no skill
  const notes = { recent: answer.scoreRecent, skills: (100 * covered) / needs.length, older: answer.scoreOlder, education: answer.scoreEducation };
  return Object.fromEntries(Object.keys(PART_WEIGHTS).map((key) => [key, filled[key] ? clamp(notes[key]) : null]));
}

// Weight of one given experience or skill.
// Positive: the item counts on its own, 20 % of the score at level 2 and 33 % at level 3 if it is the only one.
// Negative: an offer related to it loses points.
const BOOST_UNIT = 0.25;
const PENALTY_POINTS = 15;
export const BOOST_LEVELS = [[-2, t('boostStrongPenalty')], [-1, t('boostPenalty')], [1, t('boostNormal')],
  [2, t('boostBoosted')], [3, t('boostStrong')]];

const low = (value) => String(value ?? '').trim().toLowerCase();
export const experienceId = (e) => `exp:${[e.title, e.company, e.start].map(low).join('|')}`;
export const skillId = (skill) => `skill:${low(skill)}`;

/** What the offer says about each experience and skill, for the boosts. */
export function evidenceOf(answer, profile) {
  const evidence = {};
  for (const { id, note } of answer.experienceNotes ?? []) {
    const e = profile.experiences?.[id];
    if (e) evidence[experienceId(e)] = { label: [e.title, e.company].filter(Boolean).join(' — '), note: clamp(note) };
  }
  // An offer that mentions no skill does not penalise boosted skills.
  if (answer.skillNeeds?.length) {
    const asked = new Set(answer.skillNeeds.map((n) => skillId(n.skill)));
    for (const skill of profile.skills ?? []) {
      evidence[skillId(skill)] = { label: skill, note: asked.has(skillId(skill)) ? 100 : 0 };
    }
  }
  return evidence;
}

/** The model rates each part; the weighting is computed here, not left to its judgement. */
export function weightedScore({ parts, evidence = {} }, boosts = {}) {
  const keys = Object.keys(PART_WEIGHTS).filter((key) => parts[key] !== null);
  // An empty section does not count: the others share its weight.
  const sum = keys.reduce((n, key) => n + PART_WEIGHTS[key], 0);
  const share = (key) => PART_WEIGHTS[key] / sum;
  const base = keys.reduce((n, key) => n + share(key) * parts[key], 0);

  const chosen = Object.entries(boosts).filter(([id]) => evidence[id]);
  const boosted = chosen.filter(([, level]) => level > 1)
    .map(([id, level]) => ({ ...evidence[id], weight: BOOST_UNIT * (level - 1) }));
  const penalties = chosen.filter(([, level]) => level < 0)
    .map(([id, level]) => ({ label: evidence[id].label, points: Math.round((-level * PENALTY_POINTS * evidence[id].note) / 100) }))
    .filter((item) => item.points > 0);

  const total = boosted.reduce((n, item) => n + item.weight, 1);
  const percent = (value) => Math.round((100 * value) / total);
  const blended = boosted.reduce((n, item) => n + item.weight * item.note, base) / total;
  return {
    score: clamp(blended - penalties.reduce((n, item) => n + item.points, 0)),
    breakdown: [
      ...keys.map((key) => ({ label: t(`part_${key}`), note: parts[key], share: percent(share(key)) })),
      ...boosted.map((item) => ({ label: t('labelBoosted', item.label), note: item.note, share: percent(item.weight) })),
      ...penalties.map((item) => ({ label: t('labelPenalty', item.label), points: item.points })),
    ],
  };
}

/** Default job title to search for: the most recent position, else the profile headline. */
export function currentJobTitle(profile) {
  const title = splitRecent(profile?.experiences).recent[0]?.title || profile?.headline || '';
  return title
    // Details after a separator (employer, slogan, technologies) narrow the search too much.
    .split(/\s*[|•·]\s*|\s+[–—-]\s+|\s+(?:chez|at|@)\s+/i)[0]
    .replace(/\(?\b[hfm]\s*\/\s*[hfm](\s*\/\s*x)?\b\)?/i, '')
    .replace(/^(alternante?|stagiaire|apprentie?)\s+(en\s+)?/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}
