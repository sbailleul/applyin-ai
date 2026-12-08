// Reads the displayed offer. LinkedIn / Indeed selectors change often:
// JobPosting structured data and section headings are the fallback.
(() => {
  const PV = (globalThis.PV ??= {});
  PV.t = (key, ...values) => chrome.i18n.getMessage(key, values.map(String));

  const SITES = {
    linkedin: {
      title: ['.job-details-jobs-unified-top-card__job-title', '.jobs-unified-top-card__job-title', '.top-card-layout__title'],
      company: ['.job-details-jobs-unified-top-card__company-name', '.jobs-unified-top-card__company-name', '.topcard__org-name-link'],
      location: ['.job-details-jobs-unified-top-card__primary-description-container', '.jobs-unified-top-card__bullet', '.topcard__flavor--bullet'],
      description: ['#job-details', '.jobs-description__content', '.description__text'],
    },
    indeed: {
      title: ['[data-testid="jobsearch-JobInfoHeader-title"]', '.jobsearch-JobInfoHeader-title'],
      company: ['[data-testid="inlineHeader-companyName"]', '[data-company-name="true"]'],
      location: ['[data-testid="inlineHeader-companyLocation"]', '[data-testid="job-location"]'],
      description: ['#jobDescriptionText'],
    },
  };

  const clean = (text) => (text ?? '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();

  function first(selectors) {
    for (const selector of selectors) {
      const text = clean(document.querySelector(selector)?.innerText);
      if (text) return text;
    }
    return '';
  }

  function fromJsonLd() {
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const data = [JSON.parse(script.textContent)].flat();
        const job = data.find((d) => d?.['@type'] === 'JobPosting');
        if (!job) continue;
        const html = new DOMParser().parseFromString(job.description ?? '', 'text/html');
        return {
          title: clean(job.title),
          company: clean(job.hiringOrganization?.name),
          location: clean([job.jobLocation].flat()[0]?.address?.addressLocality),
          description: clean(html.body.textContent),
        };
      } catch { /* invalid JSON-LD: ignored */ }
    }
    return null;
  }

  function fromHeading() {
    const heading = [...document.querySelectorAll('h2, h3')].find((h) =>
      /^(à propos de l.offre d.emploi|about the job|description du poste|full job description|détail du poste)/i.test(h.innerText.trim()));
    // The section may be followed by "About the company": stop at the first text block.
    const box = '[data-testid="expandable-text-box"]';
    let node = heading?.parentElement;
    while (node && !node.querySelector(box) && node.innerText.length < 300) node = node.parentElement;
    if (!node || node === document.body) return '';
    return clean((node.querySelector(box) ?? node).innerText).replace(/\s*…\s*(plus|more)$/i, '');
  }

  // Signed-in LinkedIn: class names are obfuscated, rely on the links and the tab title.
  function fromLinkedIn(id) {
    // "Position | Company | LinkedIn"; the position may itself contain "|".
    const parts = document.title.replace(/^\(\d+\)\s*/, '').split(' | ');
    const tab = parts.length >= 3 && parts.at(-1) === 'LinkedIn'
      ? { title: parts.slice(0, -2).join(' | '), company: parts.at(-2) }
      : { title: '', company: '' };
    // In a result list, the title of the detail pane links to the offer. On an offer page,
    // links with the same address are tags ("On-site", "Full-time").
    const link = location.pathname.startsWith('/jobs/view/')
      ? null
      : document.querySelector(`a[href*="/jobs/view/${id}"]`);
    const companyLink = [...document.querySelectorAll('a[href*="/company/"]')]
      .find((a) => a.innerText.trim());
    const title = clean(link?.innerText) || tab.title;

    let place = '';
    let node = companyLink;
    for (let depth = 0; node && depth < 8 && !place; depth++, node = node.parentElement) {
      const line = node.innerText.split('\n').find((l) => l.includes(' · ') && l.trim() !== title);
      place = line?.split(' · ')[0] ?? '';
    }
    return { title, company: clean(companyLink?.innerText.split('\n')[0]) || tab.company, location: clean(place) };
  }

  /** Id of the displayed offer, from the URL; null outside an offer. */
  PV.jobKey = (url = new URL(location.href)) => {
    if (url.hostname.endsWith('linkedin.com')) {
      const id = url.pathname.match(/\/jobs\/view\/(?:[^/]*?-)?(\d+)/)?.[1]
        ?? (url.pathname.startsWith('/jobs') ? url.searchParams.get('currentJobId') : null);
      return id ? `linkedin:${id}` : null;
    }
    if (url.hostname.endsWith('indeed.com') && !url.hostname.startsWith('smartapply.')) {
      const id = url.searchParams.get('vjk') ?? url.searchParams.get('jk');
      return id ? `indeed:${id}` : null;
    }
    return null;
  };

  /** Returns the displayed offer, or null while the page is not loaded enough. */
  PV.extractJob = () => {
    const key = PV.jobKey();
    if (!key) return null;
    const [name, id] = key.split(':');
    const site = SITES[name];
    const fallback = fromJsonLd() ?? {};
    // Indeed: "Position - Location - Indeed.com"
    const page = name === 'linkedin' ? fromLinkedIn(id) : { title: clean(document.title.split(' - ')[0]) };
    const job = {
      key,
      url: location.href,
      title: first(site.title) || fallback.title || page.title,
      company: first(site.company) || fallback.company || page.company || '',
      location: first(site.location) || fallback.location || page.location || '',
      description: (first(site.description) || fallback.description || fromHeading()).slice(0, 20000),
    };
    return job.title && job.description.length >= 100 ? job : null;
  };
})();
