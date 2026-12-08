// Reads a result list, then an offer, when the "Recent jobs" page asks for it.
(() => {
  const PV = globalThis.PV;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const MINUTES = { minute: 1, heure: 60, hour: 60, jour: 1440, day: 1440, semaine: 10080, week: 10080, mois: 43200, month: 43200 };

  /** Age in minutes from "il y a 6 heures" / "6 hours ago"; null if absent. */
  function age(lines) {
    for (const line of lines) {
      const found = line.match(/il y a\s*(\d+)\s*(minute|heure|jour|semaine|mois)/i)
        ?? line.match(/(\d+)\s*(minute|hour|day|week|month)s? ago/i);
      if (found) return Number(found[1]) * MINUTES[found[2].toLowerCase()];
    }
    return null;
  }

  const linesOf = (node) => node.innerText.split('\n').map((l) => l.trim()).filter((l) => l && l !== '·');

  function linkedinNodes() {
    const nodes = new Map();
    for (const node of document.querySelectorAll('[componentkey^="job-card-component-ref-"]')) {
      const id = node.getAttribute('componentkey').match(/\d+$/)?.[0];
      if (id) nodes.set(id, node);
    }
    // Previous interface.
    for (const node of document.querySelectorAll('[data-occludable-job-id]')) {
      nodes.set(node.getAttribute('data-occludable-job-id'), node);
    }
    return [...nodes];
  }

  function linkedinCard([id, node]) {
    const lines = linesOf(node);
    const strip = (line) => line.replace(/^(sélectionné|selected),\s*/i, '')
      .replace(/\s*\((offre d.emploi vérifiée|verified job)\)/i, '').trim();
    const title = strip(lines[0] ?? '');
    // The title is often repeated for screen readers.
    const rest = lines.slice(1).filter((l) => strip(l) !== title);
    // LinkedIn opens one offer of the list by itself and marks it "Viewed": that was not you.
    const autoOpened = new URL(location.href).searchParams.get('currentJobId') === id;
    return {
      key: `linkedin:${id}`,
      url: `https://www.linkedin.com/jobs/view/${id}/`,
      title,
      company: rest[0] ?? '',
      location: rest[1] ?? '',
      salary: rest.find((l) => /[€$£]/.test(l)) ?? '',
      age: age(lines),
      viewed: !autoOpened && lines.some((l) => /^(consultée?|vue?|viewed)$/i.test(l)),
      applied: lines.some((l) => /^(candidature envoyée|a postulé|postulée?|applied)\b/i.test(l)),
      easy: lines.some((l) => /candidature simplifiée|easy apply/i.test(l)),
    };
  }

  function indeedNodes() {
    return [...new Map([...document.querySelectorAll('a[data-jk]')].map((a) => [a.getAttribute('data-jk'), a]))];
  }

  function indeedCard([id, link]) {
    const node = link.closest('.job_seen_beacon, li') ?? link.parentElement;
    const lines = linesOf(node);
    const text = (selector) => node.querySelector(selector)?.innerText.trim() ?? '';
    return {
      key: `indeed:${id}`,
      url: `${location.origin}/viewjob?jk=${encodeURIComponent(id)}`,
      title: link.innerText.trim(),
      company: text('[data-testid="company-name"]'),
      location: text('[data-testid="text-location"]'),
      salary: lines.find((l) => /€/.test(l)) ?? '',
      age: age(lines),
      viewed: lines.some((l) => /^(consultée?|visité|visited)$/i.test(l)),
      applied: lines.some((l) => /^(candidature envoyée|postulé|applied)\b/i.test(l)),
      easy: lines.some((l) => /candidature simplifiée|easily apply/i.test(l)),
    };
  }

  const isLinkedIn = () => location.hostname.endsWith('linkedin.com');
  const nodes = () => (isLinkedIn() ? linkedinNodes() : indeedNodes());

  async function readList() {
    const found = nodes();
    if (!found.length) {
      const empty = /aucun résultat|aucune offre|no matching jobs|no results/i.test(document.body.innerText);
      return empty ? { cards: [] } : null;
    }
    // Some cards are only filled once on screen.
    for (const [, node] of found) {
      node.scrollIntoView({ block: 'center' });
      await sleep(60);
    }
    const cards = nodes().map(isLinkedIn() ? linkedinCard : indeedCard).filter((c) => c.title);
    const similar = /du mal à trouver des correspondances exactes|trouble finding exact matches|couldn.t find exact matches/i
      .test(document.body.innerText);
    return cards.length ? { cards, similar } : null;
  }

  function nextPage() {
    const target = document.querySelector('a[data-testid="pagination-page-next"]')
      ?? [...document.querySelectorAll('button')].find((b) => /^(suivant|next)$/i.test(b.innerText.trim()));
    // The application dialog also has a "Next" button: never click inside a dialog.
    if (!target || target.disabled || target.closest('dialog, [role="dialog"]')) return false;
    target.click();
    return true;
  }

  const shown = (selector, pattern) => [...document.querySelectorAll(selector)]
    .find((e) => e.getClientRects().length && pattern.test(e.innerText?.trim() ?? ''));

  async function until(find, tries = 20) {
    for (let i = 0; i < tries; i++) {
      const found = find();
      if (found) return found;
      await sleep(250);
    }
    return null;
  }

  /** Picks companies in LinkedIn's "All filters" panel, then shows the results. Search filters only. */
  async function addCompanies(names) {
    const open = shown('button', /^(tous les filtres|all filters)$/i);
    if (!open) return null;
    open.click();
    const added = [];
    const missing = [];
    for (const name of names) {
      const field = () => document.querySelector('input[placeholder="Ajouter une entreprise"], input[placeholder="Add a company"]');
      if (!field()) (await until(() => shown('button', /ajouter une entreprise$|add a company$/i)))?.click();
      const input = await until(field);
      if (!input) return null;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, name);
      input.focus();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(1200); // suggestions of the previous text must be gone
      const label = (option) => option.innerText.split('\n')[0].trim();
      const options = () => [...document.querySelectorAll('[role="option"]')].filter((e) => e.getClientRects().length);
      const wanted = name.toLowerCase();
      const option = await until(() => options().find((o) => label(o).toLowerCase() === wanted)
        ?? options().find((o) => label(o).toLowerCase().startsWith(wanted)));
      if (!option) {
        missing.push(name);
        continue;
      }
      added.push(label(option));
      (option.querySelector('[role="button"]') ?? option).click();
      await sleep(800);
    }
    if (!added.length) return { added, missing };
    const apply = await until(() => shown('a, button', /^(afficher les résultats|show results)$/i));
    if (!apply) return null;
    const ids = () => nodes().map(([id]) => id).join();
    const before = ids();
    apply.click();
    if (!(await until(() => new URL(location.href).searchParams.get('f_C'), 40))) return null;
    // The list is replaced some time after the address: do not read the unfiltered one.
    await until(() => ids() !== before, 40);
    return { added, missing };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (message.type === 'list:read') {
      readList().then(sendResponse);
      return true;
    }
    if (message.type === 'list:companies') {
      addCompanies(message.names).then(sendResponse, () => sendResponse(null));
      return true;
    }
    if (message.type === 'list:next') sendResponse(nextPage());
    if (message.type === 'offer:read') {
      // The tab may still show the previous offer.
      sendResponse(PV.jobKey() === message.key ? PV.extractJob() : null);
    }
    return false;
  });
})();
