// Interface texts follow the language of the browser (see _locales/).
export const t = (key, ...values) => chrome.i18n.getMessage(key, values.map(String));

/** Fills the static texts of an extension page. */
export function localize(root = document) {
  root.documentElement.lang = t('locale');
  for (const node of root.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of root.querySelectorAll('[data-i18n-placeholder]')) node.placeholder = t(node.dataset.i18nPlaceholder);
}
