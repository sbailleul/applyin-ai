// Pay read from an offer, and ranking of offers. All of it is computed here, not by the model.
const SCORE_WEIGHT = 0.7;

const flat = (text) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** Approximate gross yearly amount in euros, from "40-45 k€", "2 500 € par mois", "TJM 500 €"… */
export function annualSalary(text) {
  const value = flat(text)
    .replace(/\d+([.,]\d+)? ?%/g, ' ')
    .replace(/(sur )?\b1[2-6] ?(e|ème|eme)? mois/g, ' ')
    .replace(/\b(35|37|39) ?(h\b|heures)/g, ' ');
  // Other currencies cannot be compared: the text is still shown, without an amount.
  if (!/€|\beur(os?)?\b|\d ?k\b/.test(value) || /[$£]|chf/.test(value)) return null;
  const numbers = [...value.matchAll(/(\d{1,3}(?:[ .,]\d{3})+|\d+(?:[.,]\d+)?)( ?k(?![a-z]))?/g)]
    .map(([, digits, k]) => ({
      n: Number(/[ .,]\d{3}/.test(digits) ? digits.replace(/[ .,]/g, '') : digits.replace(',', '.')),
      k: Boolean(k),
    }));
  const thousands = numbers.some((x) => x.k); // "45 – 55 k€": the k applies to both
  const factor = /tjm|jour|\/ ?j\b|\bday\b/.test(value) ? 218
    : /mois|mensuel|month|\/ ?m\b/.test(value) ? 12
    : /heure|horaire|\/ ?h\b|hour/.test(value) ? 1607
    : 1;
  const amounts = numbers
    .map(({ n, k }) => ((k || (thousands && n < 1000)) ? n * 1000 : n) * factor)
    .filter((n) => n >= 12000 && n <= 400000);
  return amounts.length ? { min: Math.min(...amounts), max: Math.max(...amounts) } : null;
}

/**
 * Pay of an offer: the one on the site's card, else the passage quoted by the model, accepted only if
 * it appears word for word in the offer.
 */
export function salaryOf(cardSalary, quote, description) {
  const cited = flat(quote) && flat(description).includes(flat(quote)) ? quote.trim() : '';
  const text = [cardSalary, cited].find((t) => annualSalary(t)) ?? cardSalary ?? '';
  return { text: text || cited, ...annualSalary(text) };
}

/** Sorts without changing the list. mode: both (default), score, salary. */
export function rank(items, mode = 'both') {
  const middle = (item) => (item.salary?.min ? (item.salary.min + item.salary.max) / 2 : null);
  const known = items.map(middle).filter((n) => n !== null);
  const low = Math.min(...known);
  const high = Math.max(...known);
  // Unknown pay: neither a bonus nor a penalty (middle of the scale).
  const pay = (item) => (middle(item) === null || high === low ? 50 : (100 * (middle(item) - low)) / (high - low));
  const keys = {
    both: (i) => [SCORE_WEIGHT * i.score + (1 - SCORE_WEIGHT) * pay(i), i.score],
    score: (i) => [i.score, middle(i) ?? 0],
    salary: (i) => [middle(i) ?? -1, i.score],
  }[mode] ?? null;
  const key = (item) => (item.score === undefined ? [-2, -2] : keys(item)); // offers not analysed yet go last
  return [...items].sort((a, b) => key(b)[0] - key(a)[0] || key(b)[1] - key(a)[1]);
}
