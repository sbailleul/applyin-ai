// The filters of LinkedIn's job search, and how they are written in a search address.
// Codes observed on linkedin.com in December 2026; the older f_WT, f_E and f_JT are ignored there.

/** Options that are switched on or off: [id, address parameter, message key]. */
export const TOGGLES = [
  ['easyApply', 'f_AL', 'filterEasyApply'],
  ['fewApplicants', 'f_EA', 'filterFewApplicants'],
  ['inNetwork', 'f_JIYN', 'filterInNetwork'],
  ['verified', 'f_VJ', 'filterVerified'],
];

/** Groups of check boxes, all carried by the f_SAL parameter: [id, attribute, message key, [code, message key]]. */
export const GROUPS = [
  ['workplace', '225001', 'filterWorkplace', [
    ['272001', 'workRemote'], ['1621001', 'workHybrid'], ['296001', 'workOnSite']]],
  ['experience', '227001', 'filterExperience', [
    ['276001', 'levelEntry'], ['277001', 'levelExperienced'], ['278001', 'levelManager'],
    ['272003', 'levelDirector'], ['279001', 'levelExecutive']]],
  ['jobType', '226001', 'filterJobType', [
    ['273001', 'typePartTime'], ['274001', 'typeContract'], ['275001', 'typeInternship'],
    ['272015', 'typeFullTime'], ['272002', 'typeVolunteer']]],
];

export function searchUrl({ site, keywords, place, days, filters = {} }) {
  if (site === 'indeed') {
    const query = new URLSearchParams({ q: keywords, l: place, sort: 'date' });
    if (days) query.set('fromage', days);
    return `https://fr.indeed.com/jobs?${query}`;
  }
  // LinkedIn's current search ignores the location parameter: the city goes in the keywords.
  const query = new URLSearchParams({ keywords: `${keywords} ${place}`.trim() });
  if (days) query.set('f_TPR', `r${days * 86400}`);
  for (const [id, parameter] of TOGGLES) if (filters[id]) query.set(parameter, 'true');
  const attributes = GROUPS.filter(([id]) => filters[id]?.length)
    .map(([id, attribute]) => `f_SA_id_${attribute}:${filters[id].join(',')}`);
  if (attributes.length) query.set('f_SAL', attributes.join('$'));
  return `https://www.linkedin.com/jobs/search-results/?${query}`;
}

export const companyNames = (text) => String(text ?? '').split(/[,;\n]/).map((n) => n.trim()).filter(Boolean);
