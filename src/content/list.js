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
    return cards.length ? { cards } : null;
  }

  function nextPage() {
    const target = document.querySelector('a[data-testid="pagination-page-next"]')
      ?? [...document.querySelectorAll('button')].find((b) => /^(suivant|next)$/i.test(b.innerText.trim()));
    // The application dialog also has a "Next" button: never click inside a dialog.
    if (!target || target.disabled || target.closest('dialog, [role="dialog"]')) return false;
    target.click();
    return true;
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (message.type === 'list:read') {
      readList().then(sendResponse);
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
