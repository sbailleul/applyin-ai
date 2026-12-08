// What the code itself writes in a CV, in the language of the job offer.
// The PDF uses the standard fonts: only languages written in Latin-1 are listed.
export const CV_LANGUAGES = {
  en: { profile: 'Profile', skills: 'Skills', experience: 'Experience', workExperience: 'Work experience',
    education: 'Education', languages: 'Languages', contact: 'Contact', present: 'present' },
  fr: { profile: 'Profil', skills: 'Compétences', experience: 'Expérience', workExperience: 'Expérience professionnelle',
    education: 'Formation', languages: 'Langues', contact: 'Contact', present: 'aujourd’hui' },
  de: { profile: 'Profil', skills: 'Kenntnisse', experience: 'Erfahrung', workExperience: 'Berufserfahrung',
    education: 'Ausbildung', languages: 'Sprachen', contact: 'Kontakt', present: 'heute' },
  es: { profile: 'Perfil', skills: 'Competencias', experience: 'Experiencia', workExperience: 'Experiencia profesional',
    education: 'Formación', languages: 'Idiomas', contact: 'Contacto', present: 'actualidad' },
  it: { profile: 'Profilo', skills: 'Competenze', experience: 'Esperienza', workExperience: 'Esperienza professionale',
    education: 'Istruzione', languages: 'Lingue', contact: 'Contatti', present: 'oggi' },
  nl: { profile: 'Profiel', skills: 'Vaardigheden', experience: 'Ervaring', workExperience: 'Werkervaring',
    education: 'Opleiding', languages: 'Talen', contact: 'Contact', present: 'heden' },
  pt: { profile: 'Perfil', skills: 'Competências', experience: 'Experiência', workExperience: 'Experiência profissional',
    education: 'Formação', languages: 'Idiomas', contact: 'Contacto', present: 'atual' },
};

export const titlesFor = (cv) => CV_LANGUAGES[cv.language] ?? CV_LANGUAGES.en;

const plain = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\.$/, '');
const monthName = (language, month, style) =>
  new Intl.DateTimeFormat(language, { month: style, timeZone: 'UTC' }).format(Date.UTC(2000, month, 15));

const MONTHS = new Map();
for (const language of Object.keys(CV_LANGUAGES)) {
  for (let month = 0; month < 12; month++) {
    for (const style of ['long', 'short']) MONTHS.set(plain(monthName(language, month, style)), month);
  }
}
const PRESENT = /^(present|aujourd.?hui|actuel(lement)?|en cours|ce jour|current|now|heute|actualidad|actualmente|oggi|attuale|heden|nu|atual|atualmente)$/;

/** Translates month names and "present" in a free-form date; years and numbers are left untouched. */
export function localizeDate(text, language) {
  if (!text || !CV_LANGUAGES[language]) return text;
  if (PRESENT.test(plain(text.trim()))) return CV_LANGUAGES[language].present;
  return text.replace(/\p{L}+\.?/gu, (word) =>
    (MONTHS.has(plain(word)) ? monthName(language, MONTHS.get(plain(word)), 'long') : word));
}
