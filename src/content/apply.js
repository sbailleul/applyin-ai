// Fills the application form. Nothing is sent from here without a click from the user,
// and screening questions are left to them.
(() => {
  const PV = (globalThis.PV ??= {});

  const FIELDS = [
    ['email', /e-?mail|courriel/],
    ['firstName', /first ?name|pr[ée]nom|given-name/],
    ['lastName', /last ?name|family-name|nom de famille|^nom\b/],
    ['phone', /phone|t[ée]l[ée]phone|mobile|\btel\b/],
    ['linkedin', /linkedin/],
    ['website', /website|site web|portfolio/],
    ['city', /^(city|ville)\b|address-level2/],
  ];

  /** Like querySelectorAll, going through open shadow roots. */
  function deepAll(selector, root = document) {
    const found = [...root.querySelectorAll(selector)];
    for (const element of root.querySelectorAll('*')) {
      if (element.shadowRoot) found.push(...deepAll(selector, element.shadowRoot));
    }
    return found;
  }

  const visible = (element) => element.getClientRects().length > 0;

  /** Application area: the LinkedIn dialog, or the whole page on smartapply. */
  PV.applyRoot = () => {
    if (location.hostname.startsWith('smartapply.')) return document;
    const dialogs = deepAll('.jobs-easy-apply-modal, [role="dialog"], dialog[open]').filter(visible);
    return dialogs.find((d) => /candidature|postuler|apply|application/i.test(d.innerText)) ?? null;
  };

  const labelOf = (input) => [
    ...[...(input.labels ?? [])].map((l) => l.innerText),
    input.getAttribute('aria-label'), input.name, input.autocomplete, input.placeholder,
  ].filter(Boolean).map((s) => s.trim().toLowerCase());

  function setValue(input, value) {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const handled = new WeakSet();

  /** If the country code is picked in a separate list ("France (+33)"), strip it from the number. */
  function nationalNumber(phone, root) {
    const code = [...deepAll('select', root)]
      .map((s) => s.selectedOptions[0]?.textContent.match(/\(\+(\d+)\)/)?.[1]).find(Boolean);
    const compact = phone.replace(/[\s.()-]/g, '');
    const prefix = code && [`+${code}`, `00${code}`].find((p) => compact.startsWith(p));
    if (!prefix) return phone;
    const rest = compact.slice(prefix.length);
    return code === '33' ? `0${rest.replace(/^0/, '')}` : rest;
  }

  function giveFile(input, pending) {
    const bytes = Uint8Array.from(atob(pending.pdfBase64), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], pending.fileName, { type: 'application/pdf' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const cvRadios = (root) => deepAll('input[type="radio"]', root)
    .filter((r) => /\.(pdf|docx?)$/i.test(r.getAttribute('aria-label') ?? ''));

  /**
   * Is the CV the site is about to send the tailored one? Based on the radio checked in the CV list,
   * or on the name shown on the review page. null when the page does not say.
   */
  PV.cvSelected = (root, fileName) => {
    const radios = cvRadios(root);
    if (radios.length) return radios.some((r) => r.checked && r.getAttribute('aria-label') === fileName);
    const text = (root.body ?? root).innerText;
    return PV.submitButton(root) && /\.(pdf|docx?)(\s|$)/i.test(text) ? text.includes(fileName) : null;
  };

  /** LinkedIn ticks "Follow the company" by default on the submit page. */
  PV.followsCompany = (root) => deepAll('input[type="checkbox"]', root).some((box) =>
    box.checked && labelOf(box).some((l) => /^(suivez|suivre|follow)\b/.test(l)));

  // LinkedIn only creates the file input (outside the dialog) when "Upload resume" is clicked:
  // click it, catch the input and keep the file chooser from opening.
  function uploadViaButton(root, pending) {
    const button = deepAll('button', root).find((b) => visible(b) && !b.disabled &&
      /^(importer le cv|importer un cv|upload resume)$/i.test(b.innerText.trim()));
    if (!button || handled.has(button)) return;
    handled.add(button);
    if (cvRadios(root).some((r) => r.getAttribute('aria-label') === pending.fileName)) return;
    let input = null;
    const intercept = (event) => {
      const target = event.composedPath()[0];
      if (target instanceof HTMLInputElement && target.type === 'file') {
        event.preventDefault();
        input = target;
      }
    };
    window.addEventListener('click', intercept, true);
    button.click();
    window.removeEventListener('click', intercept, true);
    if (input) {
      handled.add(input);
      giveFile(input, pending);
    }
  }

  /** Fills the empty fields and attaches the CV. Returns true if the CV was just put in a file input. */
  PV.fillForm = (root, pending) => {
    for (const input of deepAll('input:not([type]), input[type="text"], input[type="email"], input[type="tel"], input[type="url"]', root)) {
      if (handled.has(input) || input.value || input.disabled || input.readOnly) continue;
      const labels = labelOf(input);
      const match = FIELDS.find(([, pattern]) => labels.some((l) => pattern.test(l)));
      const value = match && pending.contact[match[0]];
      if (!value) continue;
      handled.add(input);
      setValue(input, match[0] === 'phone' ? nationalNumber(value, root) : value);
    }

    uploadViaButton(root, pending);
    let attached = false;
    for (const input of deepAll('input[type="file"]', root)) {
      if (handled.has(input) || input.disabled) continue;
      const context = [...labelOf(input), input.id, input.accept, input.parentElement?.innerText].join(' ').toLowerCase();
      // Neither the cover letter nor a photo.
      if (/lettre|cover|photo|image/.test(context) || !/\bcv\b|resume|résumé|pdf/.test(context)) continue;
      handled.add(input);
      giveFile(input, pending);
      attached = true;
    }
    return attached;
  };

  const text = (element) => (element.innerText || element.getAttribute('aria-label') || '').trim();

  /** The site's final submit button, if shown. */
  PV.submitButton = (root) => deepAll('button', root).find((b) => visible(b) && !b.disabled &&
    /^(envoyer (la|ma) candidature|submit (your )?application|déposer (la|ma) candidature|soumettre (la|ma) candidature)$/i.test(text(b))) ?? null;

  /** The button that opens the application on the offer page (application hosted by the site). */
  PV.applyButton = () => {
    const direct = document.querySelector('#indeedApplyButton, button[data-testid="indeedApplyButton-test"]');
    if (direct && visible(direct)) return direct;
    return deepAll('button, a').find((b) => visible(b) &&
      /^(candidature simplifiée|easy apply|postuler maintenant|apply now)$/i.test(text(b))) ?? null;
  };
})();
