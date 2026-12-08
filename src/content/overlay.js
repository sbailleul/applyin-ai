// Panel shown on the page: score, tailored CV, application follow-up.
(() => {
  const PV = globalThis.PV;

  const CSS = `
    :host { all: initial; }
    :host([hidden]) { display: none !important; }
    /* Inside the application dialog: on the left, so as not to cover "Next". */
    :host([popover]) .panel { right: auto; left: 20px; }
    .panel { position: fixed; right: 20px; bottom: 20px; z-index: 2147483647; width: 340px; max-height: 80vh;
      overflow: auto; box-sizing: border-box; padding: 16px; background: #fff; color: #1d2433; border: 1px solid #d9dee8;
      border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,.22); font: 13px/1.45 system-ui, sans-serif; }
    header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; font-weight: 700; }
    .score { display: flex; gap: 12px; align-items: center; }
    .ring { flex: none; width: 62px; height: 62px; border-radius: 50%; display: grid; place-items: center;
      background: conic-gradient(var(--c) calc(var(--v) * 1%), #e8ebf1 0); }
    .ring span { width: 48px; height: 48px; border-radius: 50%; background: #fff; display: grid; place-items: center;
      font-size: 17px; font-weight: 700; }
    h4 { margin: 10px 0 2px; font-size: 12px; } ul { margin: 0; padding-left: 18px; }
    pre { white-space: pre-wrap; max-height: 220px; overflow: auto; background: #f5f6f9; padding: 10px;
      border-radius: 8px; font: 11px/1.5 system-ui, sans-serif; }
    button { font: inherit; cursor: pointer; border-radius: 8px; border: 1px solid #c9d0dd; background: #fff;
      color: inherit; padding: 8px 12px; }
    button.primary { display: block; width: 100%; margin-top: 12px; background: #2457d6; border-color: #2457d6;
      color: #fff; font-weight: 600; }
    button.link { margin-top: 8px; border: 0; padding: 4px 0; color: #2457d6; background: none; }
    button:disabled { opacity: .6; cursor: default; }
    .error { color: #b3261e; margin-top: 8px; } .note { color: #5b6477; margin-top: 8px; }
  `;

  let host = null;
  let body = null;

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
  }

  // A modal dialog (LinkedIn application) makes everything outside it inert: the panel then has
  // to be placed inside, as a popover so that it is not clipped.
  function place() {
    if (!host) return;
    const modal = [...document.querySelectorAll('dialog:modal')].at(-1);
    const parent = modal ?? document.documentElement;
    if (host.parentNode === parent) return;
    if (modal) host.popover = 'manual';
    else host.removeAttribute('popover');
    parent.append(host);
    if (modal) host.showPopover();
  }

  function mount() {
    if (host) return place();
    host = el('div', { id: 'applyin-ai' });
    // Closed: the page can neither read the displayed CV nor press the buttons.
    const shadow = host.attachShadow({ mode: 'closed' });
    body = el('div');
    const close = el('button', { textContent: '✕', title: PV.t('hide'), onclick: () => { host.hidden = true; } });
    shadow.append(el('style', { textContent: CSS }),
      el('div', { className: 'panel' }, el('header', {}, 'ApplyIn AI', close), body));
    place();
  }

  function show(...nodes) {
    mount();
    host.hidden = false;
    body.replaceChildren(...nodes.filter(Boolean));
  }

  // Actions require a real click from the user.
  const button = (textContent, onClick, className = 'primary') => {
    const node = el('button', { textContent, className });
    node.addEventListener('click', (event) => { if (event.isTrusted) onClick(node); });
    return node;
  };
  const note = (textContent) => el('div', { className: 'note', textContent });
  const errorBox = (error) => el('div', { className: 'error', textContent: error.message });
  const bullets = (title, items) => items?.length
    ? el('div', {}, el('h4', { textContent: title }), el('ul', {}, ...items.map((i) => el('li', { textContent: i }))))
    : null;

  async function send(message) {
    const response = await chrome.runtime.sendMessage(message);
    if (!response?.ok) throw new Error(response?.error ?? PV.t('extensionUnavailable'));
    return response.data;
  }

  // ---- Displayed offer ------------------------------------------------------

  let current = null; // { key, job, scoreView }

  function scoreCard({ score, breakdown, verdict, matched, missing }) {
    const ring = el('div', { className: 'ring' }, el('span', { textContent: String(score) }));
    ring.style.setProperty('--v', score);
    ring.style.setProperty('--c', score >= 70 ? '#1f8a4c' : score >= 45 ? '#c77700' : '#b3261e');
    return el('div', {},
      el('div', { className: 'score' }, ring, el('div', { textContent: verdict })),
      ...breakdown.map((p) => el('div', { className: 'note', textContent: p.points
        ? PV.t('linePoints', p.label, p.points) : PV.t('lineRating', p.label, p.note, p.share) })),
      bullets(PV.t('strengths'), matched), bullets(PV.t('gaps'), missing));
  }

  function offerView(view, ...extra) {
    const { job } = view;
    show(el('div', { className: 'note', textContent: `${job.title} — ${job.company}` }), view.scoreView, ...extra);
  }

  const tailorButton = (view) => button(PV.t('tailorAndApply'), (b) => tailor(view, b));

  async function runScore(view) {
    view.scoreView = note(PV.t('computingScore'));
    offerView(view);
    try {
      view.scoreView = scoreCard(await send({ type: 'score', job: view.job }));
      if (current === view && !view.tailoring) offerView(view, tailorButton(view));
    } catch (error) {
      view.scoreView = errorBox(error);
      if (current === view && !view.tailoring) offerView(view, button(PV.t('retry'), () => runScore(view)), tailorButton(view));
    }
  }

  async function tailor(view, trigger) {
    view.tailoring = true;
    trigger.disabled = true;
    trigger.textContent = PV.t('tailoring');
    try {
      const cv = await send({ type: 'tailor', job: view.job });
      if (current !== view) return;
      offerView(view,
        bullets(PV.t('changes'), cv.changes),
        el('h4', { textContent: PV.t('proofread') }),
        el('pre', { textContent: cv.text }),
        button(PV.t('downloadPdf'), () => download(cv), 'link'),
        button(PV.t('approveCv'), () => startApply(view, cv)));
    } catch (error) {
      view.tailoring = false;
      if (current === view) offerView(view, errorBox(error), tailorButton(view));
    }
  }

  // Offer picked in "Recent jobs": the CV is tailored with no further click, then waits for review.
  async function queued(view) {
    view.tailoring = true;
    await runScore(view);
    if (current !== view) return;
    const trigger = tailorButton(view);
    offerView(view, trigger);
    await tailor(view, trigger);
  }

  function download(cv) {
    const bytes = Uint8Array.from(atob(cv.pdfBase64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    el('a', { href: url, download: cv.fileName }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function startApply(view, cv) {
    try {
      // The page may show another offer since this CV was generated.
      if (PV.jobKey() !== view.key) throw new Error(PV.t('offerChanged'));
      const target = PV.applyButton();
      if (!target) {
        download(cv);
        offerView(view, note(PV.t('noBuiltInApply')), button(PV.t('downloadAgain'), () => download(cv), 'link'));
        return;
      }
      await send({ type: 'pending:set', job: view.job, cv });
      offerView(view, note(PV.t('openingApplication')));
      target.click();
    } catch (error) {
      offerView(view, errorBox(error));
    }
  }

  // ---- Application in progress ----------------------------------------------

  let applyState = '';

  async function followApplication() {
    const root = PV.applyRoot();
    if (!root) {
      if (applyState) show(note(PV.t('applicationClosed')));
      applyState = '';
      return;
    }
    const pending = await send({ type: 'pending:get' });
    if (!pending) return;
    // Never fill in the application of an offer other than the one of the CV.
    const key = PV.jobKey();
    if (key && key !== pending.job.key) return;

    const placed = PV.fillForm(root, pending);
    // The site's CV list is authoritative when it is shown.
    const onFile = PV.cvSelected(root, pending.fileName) ?? (placed || pending.attached);
    if (onFile !== pending.attached) {
      pending.attached = onFile;
      await send({ type: 'pending:attached', value: onFile });
    }
    const submit = PV.submitButton(root);
    const follows = Boolean(submit) && PV.followsCompany(root);
    const state = `${Boolean(submit)}:${pending.attached}:${follows}`;
    if (state === applyState && host?.isConnected) return;
    applyState = state;

    const title = el('div', { className: 'note', textContent: PV.t('applicationFor', pending.job.title, pending.job.company) });
    const cancel = button(PV.t('stopFilling'), async () => {
      await send({ type: 'pending:done', sent: false });
      show(note(PV.t('fillingStopped')));
    }, 'link');
    const attached = note(pending.attached
      ? PV.t('cvAttached')
      : PV.t('cvNotAttached'));

    if (!submit) {
      show(title, attached, note(PV.t('answerQuestions')), cancel);
    } else if (!pending.attached) {
      show(title, errorBox(new Error(PV.t('cvNotSelected'))), cancel);
    } else {
      const follow = follows
        ? note(PV.t('followTicked'))
        : null;
      show(title, attached, follow, button(PV.t('sendApplication'), async (b) => {
        const target = PV.submitButton(PV.applyRoot() ?? document);
        if (!target) { applyState = ''; return; }
        b.disabled = true;
        target.click();
        await send({ type: 'pending:done', sent: true });
        applyState = '';
        show(title, note(PV.t('sendingRequested')),
          button(PV.t('backToJobs'), () => send({ type: 'openJobs' }), 'link'));
      }), cancel);
    }
  }

  // ---- Loop -----------------------------------------------------------------

  // LinkedIn and Indeed switch offers without reloading the page: poll.
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const key = PV.jobKey();
      if (key && key !== current?.key) {
        const job = PV.extractJob();
        // Right after switching offers, the page may still show the previous one.
        if (job && job.description !== current?.job.description) {
          const view = (current = { key, job });
          applyState = '';
          const { ready, autoScore, scanning, tailor: wanted } = await send({ type: 'status', key });
          if (scanning) {
            if (host) host.hidden = true;
          } else if (!ready) {
            view.scoreView = note(PV.t('addProfile'));
            offerView(view, button(PV.t('openProfile'), () => send({ type: 'openOptions' })),
              button(PV.t('done'), () => { current = null; }, 'link'));
          } else if (wanted) {
            queued(view);
          } else if (autoScore) {
            runScore(view);
          } else {
            view.scoreView = null;
            offerView(view, button(PV.t('computeScore'), () => runScore(view)), tailorButton(view));
          }
        }
      } else if (!key && current) {
        current = null;
        if (host) host.hidden = true;
      }
      await followApplication();
      place();
    } catch (error) {
      // Extension reloaded: this script is orphaned, stop.
      if (!chrome.runtime?.id) clearInterval(timer);
      else console.warn('[ApplyIn AI]', error);
    } finally {
      busy = false;
    }
  }

  const timer = setInterval(tick, 800);
  tick();
})();
