#!/usr/bin/env python3
"""End-to-end test in Chromium, with no network: job pages and LM Studio are faked.

    python3 test/e2e.py [screenshot_folder]

Standard library only (driven through --remote-debugging-pipe). The fake sites are in French.
"""
import base64, json, os, re, select, shutil, subprocess, sys, tempfile, time, urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = Path(__file__).resolve().parent / "fixtures"
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="pv-out-"))
PAGES = {
    "https://www.linkedin.com/jobs/view/123/": "linkedin.html",
    "https://fr.indeed.com/viewjob?jk=abc": "indeed.html",
    "https://smartapply.indeed.com/form": "smartapply.html",
}


# Fake profile: same sections, scrolling inside <main> and a block about other people at the bottom.
ME = "https://www.linkedin.com/in/camille-exemple/"


def profile_page(url):
    path = url[len(ME):]
    if url.startswith("https://www.linkedin.com/in/autre/"):
        body = "<main><section><h2>Une autre personne</h2><p>Directrice</p></section></main>"
    elif path == "":
        body = ('<main><section><h2>Camille Éxemple</h2><p>Développeuse backend</p><a href="/in/camille-exemple/edit/intro/">Modifier</a>'
                '</section><section><h2>Infos</h2><p>MARQUE-INFOS</p></section>'
                '<section><h2>Activité</h2><p>MARQUE-ACTIVITE</p></section></main>')
    elif path == "overlay/contact-info/":
        # As on LinkedIn: only the domain is shown, the address goes through a redirect.
        body = ('<main></main><dialog open><h2>Coordonnées</h2><p>MARQUE-CONTACT</p>'
                '<a href="https://www.linkedin.com/in/camille-exemple/">linkedin.com/in/camille-exemple</a>'
                '<a href="https://www.linkedin.com/safety/go/?url=https%3A%2F%2Fgithub%2Ecom%2Fcamille-exemple&amp;urlhash=x">github.com</a>'
                '<a href="https://camille.example.test/portfolio">camille.example.test</a>'
                '<a href="mailto:camille@example.test">camille@example.test</a></dialog>')
    elif path == "details/skills/":
        # Like LinkedIn: the next batch only arrives when the end of the list is on screen,
        # and a long block of suggestions separates it from the bottom of the page.
        body = ('<main style="display:block;height:200px;overflow:auto"><section><h2>skills</h2><div id="list">'
                '<div style="height:300px">MARQUE-skills</div></div><div id="sentinel">…</div></section>'
                '<section><div style="height:2000px">MARQUE-TIERS</div></section></main><script>'
                'let chunk = 0, busy = false; new IntersectionObserver((e) => { if (!e[0].isIntersecting || busy || chunk > 2) return;'
                ' busy = true; setTimeout(() => { chunk++; list.insertAdjacentHTML("beforeend", '
                '`<div style="height:400px">${chunk === 3 ? "SUITE-skills React.js" : "tranche " + chunk}</div>`); busy = false; }, 900); })'
                '.observe(sentinel);</script>')
    else:
        name = path.split("/")[1]
        # The rest only loads when the middle of the list is on screen.
        body = (f'<main style="display:block;height:200px;overflow:auto"><section><h2>{name}</h2>'
                f'<div style="height:300px">MARQUE-{name}</div><div id="sentinel">…</div><div style="height:600px"></div>'
                '<div id="more"></div></section><section><h2>Autres pages consultées</h2><p>MARQUE-TIERS</p></section>'
                '<footer>MARQUE-PIED</footer></main><script>new IntersectionObserver((e)=>{ if (e[0].isIntersecting) '
                f'more.textContent="SUITE-{name}"; }}).observe(sentinel);</script>')
    return f'<!doctype html><meta charset="utf-8"><body>{body}</body>'.encode()


def search_page():
    """Fake result list, modelled on the LinkedIn interface (two pages)."""
    def card(job_id, *lines):
        return f'<div componentkey="job-card-component-ref-{job_id}">' + "".join(f"<p>{l}</p>" for l in lines) + "</div>"
    first = (card(123, "Développeur Rust (offre d’emploi vérifiée)", "Développeur Rust", "Exemple SA", "Lyon (Hybride)",
                  "Publication il y a 3 heures", "Candidature simplifiée")
             + card(222, "Offre déjà consultée", "Autre SA", "Lyon", "Consulté")
             + card(333, "Offre déjà envoyée", "Autre SA", "Lyon", "Candidature envoyée"))
    second = card(456, "Ingénieur backend", "Salaire SAS", "Lyon", "Publication il y a 5 heures")
    # "All filters" panel, with the company picker of the real site.
    panel = ('<button id="all">Tous les filtres</button><div id="panel" hidden><button id="add">Ajouter une entreprise</button>'
             '<div id="found"></div><a id="show" href="#">Afficher les résultats</a></div>')
    script = f"""<script>next.onclick = () => {{ list.innerHTML = {json.dumps(second)}; next.disabled = true; }};
      all.onclick = () => {{ panel.hidden = false; }};
      add.onclick = () => {{
        const input = Object.assign(document.createElement('input'), {{ placeholder: 'Ajouter une entreprise' }});
        input.oninput = () => {{ found.innerHTML = input.value.toLowerCase().startsWith('salaire')
          ? '<div role="option">Salaire SAS<br>Logiciels</div>' : '';
          if (found.firstChild) found.firstChild.onclick = () => {{ found.dataset.picked = '1'; }}; }};
        add.replaceWith(input);
      }};
      show.onclick = (event) => {{ event.preventDefault(); if (!found.dataset.picked) return;
        history.pushState(null, '', location.pathname + location.search + '&f_C=42');
        list.innerHTML = {json.dumps(second)}; next.disabled = true; }};</script>"""
    return ('<!doctype html><meta charset="utf-8"><body>' + panel + '<div id="list">' + first +
            '</div><button id="next">Suivant</button>' + script + '</body>').encode()


def salaried_page():
    page = (FIXTURES / "linkedin.html").read_text()
    return (page.replace("Développeur Rust", "Ingénieur backend").replace("Exemple SA", "Salaire SAS")
            .replace("revue de code.", "revue de code. Salaire : 55 000 € à 65 000 € brut annuel.")).encode()


class Browser:
    def __init__(self, language="en_US"):
        self.profile = tempfile.mkdtemp(prefix="pv-profile-")
        to_r, to_w = os.pipe()
        from_r, from_w = os.pipe()

        def wire():
            a, b = os.dup(to_r), os.dup(from_w)
            os.dup2(a, 3)
            os.dup2(b, 4)

        self.proc = subprocess.Popen(
            ["chromium", "--headless=new", "--remote-debugging-pipe", f"--user-data-dir={self.profile}",
             f"--load-extension={ROOT}", f"--disable-extensions-except={ROOT}", "--no-first-run",
             "--window-size=1200,800", "--host-resolver-rules=MAP * ~NOTFOUND", "about:blank"],
            preexec_fn=wire, close_fds=False, env=dict(os.environ, LANGUAGE=language), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os.close(to_r)
        os.close(from_w)
        self.w, self.r, self.buffer, self.next_id, self.replies = to_w, from_r, b"", 0, {}
        self.errors = []
        self.requested = []

    def write(self, method, params=None, session=None):
        self.next_id += 1
        message = {"id": self.next_id, "method": method, "params": params or {}}
        if session:
            message["sessionId"] = session
        os.write(self.w, json.dumps(message).encode() + b"\0")
        return self.next_id

    def pump(self, timeout=0.1):
        if not select.select([self.r], [], [], timeout)[0]:
            return
        chunk = os.read(self.r, 1 << 20)
        if not chunk:
            raise RuntimeError("Chromium stopped")
        self.buffer += chunk
        *messages, self.buffer = self.buffer.split(b"\0")
        for raw in messages:
            self.handle(json.loads(raw))

    def handle(self, message):
        if "id" in message:
            self.replies[message["id"]] = message
        elif message["method"] == "Target.attachedToTarget":
            # Tab opened by the extension: intercept before its first load.
            params = message["params"]
            if params["waitingForDebugger"]:
                if params["targetInfo"]["type"] == "page":
                    self.write("Fetch.enable", {"patterns": [{"urlPattern": "https://*"}]}, params["sessionId"])
                self.write("Runtime.runIfWaitingForDebugger", session=params["sessionId"])
        elif message["method"] == "Fetch.requestPaused":
            params, session = message["params"], message["sessionId"]
            url = params["request"]["url"]
            self.requested.append(url)
            name = PAGES.get(url)
            body = (FIXTURES / name).read_bytes() if name else b""
            if url.startswith("https://www.linkedin.com/in/"):
                name, body = "profil", profile_page(url)
            if url.startswith("https://www.linkedin.com/jobs/search-results/"):
                name, body = "liste", search_page()
            if url == "https://www.linkedin.com/jobs/view/456/":
                name, body = "offre", salaried_page()
            self.write("Fetch.fulfillRequest", {
                "requestId": params["requestId"], "responseCode": 200 if name else 404,
                "responseHeaders": [{"name": "content-type", "value": "text/html; charset=utf-8"}],
                "body": base64.b64encode(body).decode()}, session)
        elif message["method"] == "Runtime.exceptionThrown":
            self.errors.append(message["params"]["exceptionDetails"])

    def call(self, method, params=None, session=None):
        wanted = self.write(method, params, session)
        end = time.time() + 20
        while wanted not in self.replies:
            if time.time() > end:
                raise TimeoutError(method)
            self.pump()
        reply = self.replies.pop(wanted)
        if "error" in reply:
            raise RuntimeError(f"{method}: {reply['error']}")
        return reply["result"]

    def attach(self, target_id):
        session = self.call("Target.attachToTarget", {"targetId": target_id, "flatten": True})["sessionId"]
        self.call("Runtime.enable", session=session)
        return session

    def eval(self, session, expression):
        result = self.call("Runtime.evaluate", {
            "expression": expression, "awaitPromise": True, "returnByValue": True}, session)
        if "exceptionDetails" in result:
            raise RuntimeError(result["exceptionDetails"])
        return result["result"].get("value")

    def wait(self, check, what, timeout=15):
        end = time.time() + timeout
        while time.time() < end:
            value = check()
            if value:
                return value
            for _ in range(3):
                self.pump()
        raise AssertionError(f"Timed out: {what}")

    def nodes(self, session):
        def walk(node):
            yield node
            for key in ("children", "shadowRoots"):
                for child in node.get(key, []):
                    yield from walk(child)
        return walk(self.call("DOM.getDocument", {"depth": -1, "pierce": True}, session)["root"])

    def panel_text(self, session):
        """Panel text, including inside its closed shadow root."""
        host = next((n for n in self.nodes(session) if "applyin-ai" in n.get("attributes", [])), None)
        if not host:
            return ""

        def text(node):
            if node["nodeName"] == "STYLE":
                return ""
            own = node.get("nodeValue", "") if node["nodeName"] == "#text" else ""
            return " ".join([own] + [text(c) for k in ("shadowRoots", "children") for c in node.get(k, [])])

        return " ".join(text(host).split())

    def click(self, session, label):
        """Real mouse click on a button, picked by its label."""
        def find():
            for node in self.nodes(session):
                if node["nodeName"] in ("BUTTON", "A") and any(
                        c.get("nodeValue", "").strip() == label for c in node.get("children", [])):
                    return node
        node = self.wait(find, f"button {label!r}")
        target = {"backendNodeId": node["backendNodeId"]}
        self.call("DOM.scrollIntoViewIfNeeded", target, session)
        quad = self.call("DOM.getBoxModel", target, session)["model"]["content"]
        x, y = sum(quad[0::2]) / 4, sum(quad[1::2]) / 4
        for kind in ("mousePressed", "mouseReleased"):
            self.call("Input.dispatchMouseEvent", {
                "type": kind, "x": x, "y": y, "button": "left", "clickCount": 1}, session)

    def shot(self, session, name):
        data = self.call("Page.captureScreenshot", session=session)["data"]
        (OUT / name).write_bytes(base64.b64decode(data))

    def page(self):
        target = self.call("Target.createTarget", {"url": "about:blank"})["targetId"]
        session = self.attach(target)
        self.call("Page.enable", session=session)
        self.call("Fetch.enable", {"patterns": [{"urlPattern": "https://*"}]}, session)
        return session

    def close(self):
        self.proc.kill()
        self.proc.wait()
        shutil.rmtree(self.profile, ignore_errors=True)


PROFILE = {
    "firstName": "Camille", "lastName": "Éxemple", "email": "camille@example.test", "phone": "+33 6 00 00 00 00",
    "city": "Lyon", "linkedin": "", "website": "", "headline": "Développeuse backend", "summary": "Cinq ans de Rust.",
    "skills": ["Rust", "PostgreSQL", "Docker"],
    "experiences": [{"title": "Développeuse", "company": "ACME", "location": "Lyon", "start": "2021", "end": "2026",
                     "bullets": ["Conception d’API (REST) \\ cœur métier : " + "un texte assez long pour être replié " * 5]}],
    "education": [{"degree": "Master informatique", "school": "Université de Lyon", "start": "2019", "end": "2021"}],
    "languages": ["Français", "Anglais"],
}

# Fake LM Studio, installed in the service worker.
FAKE_API = """
globalThis.apiCalls = [];
globalThis.loads = [];
globalThis.loaded = [];
globalThis.fetch = async (url, init) => {
  if (url.endsWith('/api/v1/models')) {
    const llm = (key) => ({ type: 'llm', key, max_context_length: 131072, loaded_instances: globalThis.loaded.includes(key)
      ? [{ id: key, config: { context_length: 16384 } }] : [] });
    return Response.json({ models: [llm('modele-a'), llm('modele-b'), { type: 'embedding', key: 'vecteurs', loaded_instances: [] }] });
  }
  const body = JSON.parse(init.body);
  if (url.endsWith('/api/v1/models/load')) {
    loads.push(body);
    loaded.push(body.model);
    return Response.json({ instance_id: body.model, status: 'loaded' });
  }
  apiCalls.push({ url, body });
  const wanted = body.response_format.json_schema.schema.properties;
  const paid = body.messages[1].content.includes('55 000');
  // Ten requested skills, `n` of them in the list; the rest is made up and must be ignored.
  const needs = (n) => Array.from({ length: 10 }, (_, i) => ({ need: `exigence ${i}`, skill: i < n ? 'Rust' : 'Inventée' }));
  const out = wanted.salaryQuote ? { summary: paid ? 'RESUME-SALAIRE' : 'RESUME-RUST',
      salaryQuote: paid ? '55 000 € à 65 000 €' : '900 000 € par an', scoreRecent: paid ? 60 : 90, skillNeeds: needs(paid ? 10 : 9), experienceNotes: [{ id: 0, note: paid ? 100 : 0 }], scoreOlder: 0, scoreEducation: paid ? 60 : 90,
      verdict: 'Correct.', matched: [], missing: [] }
    : wanted.scoreRecent ? { scoreRecent: 90, skillNeeds: needs(6), experienceNotes: [{ id: 0, note: 40 }], scoreOlder: 0, scoreEducation: 50, verdict: 'Bonne correspondance.', matched: ['Rust'], missing: ['Kubernetes'] }
    : wanted.headline && !wanted.firstName ? { hiddenSkills: wanted.hiddenSkills && body.messages[1].content.includes('sans Docker') ? ['Docker'] : [], hiddenExperiences: [], language: 'fr', profileLanguage: 'fr', headline: 'Développeuse Rust', summary: 'Cinq ans de Rust en production.',
        skills: ['PostgreSQL', 'Rust', 'Kubernetes'], experiences: [{ id: 0, bullets: ['API Rust'] }] }
    : %s;
  const json = JSON.stringify(out);
  const choices = [
    { delta: { reasoning_content: 'réflexion à ignorer' } },
    { delta: { content: json.slice(0, 20) } },
    { delta: { content: json.slice(20) } },
    { delta: {}, finish_reason: 'stop' },
  ];
  return new Response(choices.map((c) => `data: ${JSON.stringify({ choices: [c] })}\\n\\n`).join('') + 'data: [DONE]\\n\\n');
};
""" % json.dumps(PROFILE)


def check_site(browser, worker, url, shot_prefix):
    page = browser.page()
    browser.call("Page.navigate", {"url": url}, page)
    browser.wait(lambda: "82" in browser.panel_text(page), f"score on {url}")
    browser.shot(page, f"{shot_prefix}-1-score.png")

    browser.click(page, "Tailor my CV and apply")
    browser.wait(lambda: "proofread it" in browser.panel_text(page), "CV preview")
    preview = browser.panel_text(page)
    assert "API Rust" in preview and "ACME" in preview
    assert "COMPÉTENCES" in preview and "EXPÉRIENCE" in preview, "CV titles not in the offer language"
    for change in ["Headline: “Développeuse Rust”", "Summary rewritten", "Skills not shown: Docker",
                   "Skills reordered", "Bullets reworded: Développeuse — ACME"]:
        assert change in preview, change
    assert "PostgreSQL, Rust" in preview and "Rust, Kubernetes" not in preview, "made-up skill not filtered"
    browser.shot(page, f"{shot_prefix}-2-cv.png")
    browser.click(page, "Approve this CV and fill in the application")
    return page


def check_watch(browser, worker, extension_id):
    """Recent jobs: reading new ones, digests, ranking and the chosen application."""
    salaries = ["40K € par yr - 45K € par yr", "45-55k€", "2 500 € brut par mois sur 13 mois", "TJM : 500 €/jour",
                "45 000,00 € à 55 000 € pour 39h", "$120,000 a year", "levée de 20 M€", "Télétravail 2 jours"]
    page = browser.page()
    browser.call("Page.navigate", {"url": f"chrome-extension://{extension_id}/src/jobs/jobs.html"}, page)
    browser.wait(lambda: browser.eval(page, "location.protocol === 'chrome-extension:' && document.readyState === 'complete'"),
                 "jobs page")
    parsed = browser.eval(page, f"import('/src/ranking.js').then(m => {json.dumps(salaries)}.map(t => {{ const s = m.annualSalary(t); return s && [s.min, s.max]; }}))")
    assert parsed == [[40000, 45000], [45000, 55000], [30000, 30000], [109000, 109000], [45000, 55000], None, None, None], parsed

    browser.eval(worker, "chrome.storage.local.remove(['seen', 'history'])")
    browser.call("Page.reload", session=page)
    browser.wait(lambda: browser.eval(page, "document.querySelector('#keywords')?.value"), "pre-filled search")
    titles = [{"experiences": [{"title": "Stagiaire web", "start": "2018", "end": "2019"},
                               {"title": "Développeur .NET / Angular (H/F) - Pôle risques", "start": "2022", "end": "aujourd’hui"}]},
              {"experiences": [{"title": "Alternante en développement chez ACME", "start": "2024"}]},
              {"headline": "Data Engineer | Python | Passionné", "experiences": []}]
    got = browser.eval(page, f"import('/src/score.js').then(m => {json.dumps(titles)}.map(m.currentJobTitle))")
    assert got == ["Développeur .NET / Angular", "développement", "Data Engineer"], got
    assert browser.eval(page, "document.querySelector('#keywords').value") == \
        browser.eval(page, "chrome.storage.local.get('profile').then(r => r.profile.experiences[0].title)"), "current job title"
    # The number of offers is free, 20 by default.
    assert browser.eval(page, "(i => [i.type, i.value])(document.querySelector('#max'))") == ["number", "20"]
    status = lambda: browser.eval(page, "document.querySelector('#status').textContent")
    offers = lambda: browser.eval(page, "[...document.querySelectorAll('article')].map(a => a.innerText)")
    browser.click(page, "Search")
    browser.wait(lambda: "new offer(s)" in status(), "search finished", timeout=90)
    assert status().startswith("2 new offer(s) out of 4"), status()
    found = offers()
    assert len(found) == 2 and "RESUME-RUST" in found[0] and "RESUME-SALAIRE" in found[1], found
    assert "Pay not stated" in found[0], "salary made up by the model accepted"
    assert "55 – 65 k€" in found[1], found[1]
    browser.shot(page, "jobs.png")
    for mode, first in (("salary", "RESUME-SALAIRE"), ("score", "RESUME-RUST")):
        browser.eval(page, f"{{ const s = document.querySelector('#sort'); s.value = '{mode}'; s.dispatchEvent(new Event('change')); }}")
        browser.wait(lambda: first in offers()[0], f"sort by {mode}")

    calls_before = len(browser.eval(worker, "apiCalls"))
    settings = browser.page()
    browser.call("Page.navigate", {"url": f"chrome-extension://{extension_id}/src/options/options.html"}, settings)
    browser.wait(lambda: browser.eval(settings, "document.querySelectorAll('#boostSkills select').length === 3"), "per-item weights")
    assert not browser.eval(settings, "document.querySelector('input[type=range]')"), "global sliders still there"
    # Boosting one experience moves up the offer related to it.
    def boost(kind, level):
        browser.eval(settings, f"{{ const s = document.querySelector('#boost{kind} select'); s.value = '{level}'; "
                               "s.dispatchEvent(new Event('change')); }")
    boost("Experiences", 3)
    browser.wait(lambda: "RESUME-SALAIRE" in offers()[0] and offers()[0].split()[0] == "79", "boosted experience")
    assert offers()[1].split()[0] == "60", offers()[1]
    boost("Experiences", 1)
    # Boosted skill: both fake offers ask for Rust.
    boost("Skills", 2)
    browser.wait(lambda: [o.split()[0] for o in offers()] == ["92", "75"], "boosted skill")
    browser.shot(settings, "weights.png")
    boost("Skills", -1)
    browser.wait(lambda: [o.split()[0] for o in offers()] == ["75", "53"], "penalised skill")
    boost("Skills", 1)
    # Penalised experience: only the related offer loses points.
    boost("Experiences", -2)
    browser.wait(lambda: [o.split()[0] for o in offers()] == ["90", "38"], "penalised experience")
    browser.click(settings, "Reset everything to “Normal”")
    browser.wait(lambda: [o.split()[0] for o in offers()] == ["90", "68"], "weights reset")
    assert len(browser.eval(worker, "apiCalls")) == calls_before, "model queried again"

    # Search again: nothing new.
    browser.eval(page, "document.querySelector('#status').textContent = ''")
    browser.click(page, "Search")
    browser.wait(lambda: "new offer" in status(), "second search", timeout=90)
    assert status().startswith("No new offer"), status()

    # Apply to the ticked offer: the CV is tailored by itself, nothing is sent.
    before = len(browser.eval(worker, "apiCalls"))
    browser.eval(page, "document.querySelector('article input').click()")
    browser.click(page, "Apply to the selection (1)")

    def offer_tab():
        targets = browser.call("Target.getTargets")["targetInfos"]
        return next((t for t in targets if t["url"] == "https://www.linkedin.com/jobs/view/123/" and t["type"] == "page"
                     and t["targetId"] not in opened), None)
    opened = browser.opened_offers
    tab = browser.attach(browser.wait(offer_tab, "offer tab")["targetId"])
    browser.wait(lambda: "proofread it" in browser.panel_text(tab), "CV tailored without a click")
    assert not browser.eval(tab, "document.querySelector('#modal').open"), "application opened without approval"
    assert len(browser.eval(worker, "apiCalls")) == before + 1, "score computed again instead of reused"


def check_filters(browser, worker, extension_id):
    """The LinkedIn filters end up in the search address; companies are picked on the page."""
    browser.eval(worker, "chrome.storage.local.remove(['seen', 'history', 'digest', 'search'])")
    page = browser.page()
    browser.call("Page.navigate", {"url": f"chrome-extension://{extension_id}/src/jobs/jobs.html"}, page)
    browser.wait(lambda: browser.eval(page, "document.querySelectorAll('#filterBoxes input').length === 17"), "filter boxes")
    tick = lambda name, value: browser.eval(page, f"document.querySelector('#filterBoxes input[name={name}][value=\\'{value}\\']').click()")
    for name, value in [("toggle", "easyApply"), ("toggle", "verified"), ("workplace", "272001"), ("workplace", "1621001"),
                        ("experience", "277001"), ("jobType", "272015")]:
        tick(name, value)
    browser.eval(page, "document.querySelector('#days').value = '30'; document.querySelector('#companies').value = 'salaire, inconnue';"
                       "document.querySelector('#filters').dispatchEvent(new Event('input'))")
    assert browser.eval(page, "document.querySelector('#filterCount').textContent") == "(7)"
    del browser.requested[:]
    browser.click(page, "Search")
    status = lambda: browser.eval(page, "document.querySelector('#status').textContent")
    browser.wait(lambda: "new offer" in status(), "filtered search", timeout=90)
    url = next(u for u in browser.requested if "/jobs/search-results/" in u)
    query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
    assert query == {"keywords": query["keywords"], "f_TPR": "r2592000", "f_AL": "true", "f_VJ": "true",
                     "f_SAL": "f_SA_id_225001:272001,1621001$f_SA_id_227001:277001$f_SA_id_226001:272015"}, query
    assert status().startswith("1 new offer(s) out of 1"), status()  # only the filtered list is read
    assert "Companies: Salaire SAS." in status() and "not found on LinkedIn: inconnue" in status(), status()
    browser.call("Page.reload", session=page)
    browser.wait(lambda: browser.eval(page, "document.querySelector('#filterCount')?.textContent") == "(7)", "filters remembered")
    browser.shot(page, "filters.png")

    # No company found: the search stops instead of reading an unfiltered list.
    browser.eval(page, "document.querySelector('#companies').value = 'inconnue'")
    browser.click(page, "Search")
    browser.wait(lambda: "not found on LinkedIn" in status(), "unknown company", timeout=90)
    assert "new offer" not in status(), status()


def check_french(browser_class):
    """The interface follows the browser language; the CV follows the language of the offer."""
    browser = browser_class("fr_FR")
    try:
        target = browser.wait(lambda: next((t for t in browser.call("Target.getTargets")["targetInfos"]
                              if t["type"] == "service_worker" and t["url"].endswith("/src/background.js")), None), "worker")
        extension_id = target["url"].split("/")[2]
        worker = browser.attach(target["targetId"])
        browser.eval(worker, FAKE_API)
        browser.eval(worker, f"chrome.storage.local.set({json.dumps({'profile': PROFILE})})")
        page = browser.page()
        browser.call("Page.navigate", {"url": "https://www.linkedin.com/jobs/view/123/"}, page)
        browser.wait(lambda: "Adapter mon CV et postuler" in browser.panel_text(page), "French panel")
        assert "3 dernières expériences" in browser.panel_text(page)
        assert "in French" in browser.eval(worker, "apiCalls[0].body.messages[0].content"), "verdict not asked in French"

        options = browser.page()
        browser.call("Page.navigate", {"url": f"chrome-extension://{extension_id}/src/options/options.html"}, options)
        heading = lambda: browser.eval(options, "document.querySelector('h1')?.textContent")
        browser.wait(lambda: heading() == "Mon profil", "French settings")
        empty = browser.eval(options, "[...document.querySelectorAll('[data-i18n]')].filter(n => !n.textContent).map(n => n.dataset.i18n)")
        assert not empty, empty

        profile = {"skills": ["Rust", "Gestion de projet"], "languages": ["Anglais"],
                   "experiences": [{"title": "Développeuse", "company": "ACME", "start": "mars 2021", "end": "aujourd’hui"}],
                   "education": [{"degree": "Master informatique", "school": "Université de Lyon", "start": "2019", "end": "2021"}]}
        answer = {"language": "en", "headline": "", "summary": "", "skills": ["Gestion de projet", "Rust"], "experiences": []}
        glossary = [["Développeuse", "Developer"], ["Gestion de projet", "Project management"], ["Anglais", "English"],
                    ["Master informatique", "MSc Computer Science"], ["ACME", "NOT-ALLOWED"]]
        cv, changes, texts = browser.eval(options, f"import('/src/cv.js').then(m => {{ const p = {json.dumps(profile)}; "
                                          f"const merged = m.mergeTailored(p, {json.dumps(answer)}); "
                                          f"const cv = m.translateCv(merged, new Map({json.dumps(glossary[:-1])})); "
                                          "return [cv, m.describeChanges(p, cv), m.translatable(merged)]; })")
        assert not {"ACME", "Université de Lyon"} & set(texts), "employer or school sent to translation"
        job = cv["experiences"][0]
        assert (job["title"], job["company"], job["start"], job["end"]) == ("Developer", "ACME", "March 2021", "present"), job
        assert cv["skills"] == ["Project management", "Rust"] and cv["languages"] == ["English"], cv
        assert cv["education"][0]["degree"] == "MSc Computer Science" and cv["education"][0]["school"] == "Université de Lyon"
        assert "Traduit : Développeuse → Developer" in changes and not any("non affichées" in c for c in changes), changes
        # Skills: those named by the offer first, then the order of the model, then the ones it forgot.
        skills = ["Git", "JavaScript", "Java", "C", "C++", "React.js", "Docker"]
        offer = {"title": "Développeur Java", "description": "Du React et du C++, c’est tout."}
        ordered = browser.eval(options, f"import('/src/cv.js').then(m => m.orderSkills({json.dumps(skills)}, "
                                        f"['Docker', 'C++', 'Inventée', 'Git', 'Java'], {json.dumps(offer)}))")
        assert ordered == ["C++", "Java", "React.js", "Docker", "Git", "JavaScript", "C"], ordered

        # Links: in full in every design, however long, with the logo of the recognised sites.
        long = "https://www.example.test/" + "portfolio-" * 14 + "FIN"
        cv = dict(PROFILE, linkedin=ME, website="https://github.com/camille-exemple", links=[long])
        logos = browser.eval(options, "import('/src/links.js').then(m => ['https://github.com/x', 'camille.github.io',"
                                      " 'gitlab.com/x', 'https://dev.to/x', 'https://notgithub.com/x', 'example.test']"
                                      ".map(u => Boolean(m.linkLogo(u))))")
        assert logos == [True, True, True, True, False, False], logos
        for design in ["modern", "classic", "sidebar", "editorial"]:
            pdf = browser.eval(options, f"import('/src/pdf.js').then(m => btoa(m.buildPdf({json.dumps(cv)}, '{design}')))")
            (OUT / f"links-{design}.pdf").write_bytes(base64.b64decode(pdf))
            text = subprocess.run(["pdftotext", str(OUT / f"links-{design}.pdf"), "-"], capture_output=True, text=True,
                                  check=True).stdout
            joined = "".join(text.split())
            assert "github.com/camille-exemple" in joined and "FIN" in joined, (design, text)
            assert joined.count("portfolio-") == 14, (design, text)

        # The number of skills is a setting: 6 by default, all of them when emptied.
        assert browser.eval(options, "document.querySelector('#maxSkills').value") == "6", "default number"
        count = lambda n: browser.eval(options, f"import('/src/cv.js').then(m => m.shownSkills({json.dumps(list('abcdefghi'))}, {n}).length)")
        assert (count("undefined"), count(2), count(0)) == (6, 2, 9)
        field = lambda value: browser.eval(options, f"{{ const f = document.querySelector('#maxSkills'); f.value = '{value}';"
                                                    " f.dispatchEvent(new Event('change')); }")
        stored = lambda: browser.eval(options, "chrome.storage.local.get('maxSkills').then(r => r.maxSkills)")
        field("2")
        browser.wait(lambda: stored() == 2, "number saved")
        field("")
        browser.wait(lambda: stored() == 0, "all skills again")
        assert not browser.errors, browser.errors
    finally:
        browser.close()


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    browser = Browser()
    try:
        def find_worker():
            targets = browser.call("Target.getTargets")["targetInfos"]
            return next((t for t in targets if t["type"] == "service_worker"
                         and t["url"].endswith("/src/background.js")), None)
        target = browser.wait(find_worker, "extension service worker")
        extension_id = target["url"].split("/")[2]
        worker = browser.attach(target["targetId"])
        browser.eval(worker, FAKE_API)
        browser.eval(worker, f"chrome.storage.local.set({json.dumps({'profile': PROFILE, 'maxSkills': 2})})")

        # LinkedIn: multi-step application dialog.
        page = check_site(browser, worker, "https://www.linkedin.com/jobs/view/123/", "linkedin")
        browser.wait(lambda: browser.eval(page, "document.querySelector('#first')?.value") == "Camille", "first name filled")
        assert browser.eval(page, "document.querySelector('#mail').value") == "camille@example.test"
        assert browser.eval(page, "document.querySelector('#phone').value") == "0600000000"
        assert browser.eval(page, "document.querySelector('#salary').value") == "", "screening question left to the user"
        browser.click(page, "Suivant")
        browser.wait(lambda: browser.eval(page, "document.body.dataset.cv"), "CV attached")
        name = browser.eval(page, "document.body.dataset.cv")
        assert re.fullmatch(r"CV-Camille-Exemple-\d{8}-\d{6}\.pdf", name), name
        assert not browser.eval(page, "document.body.dataset.picker"), "file chooser not blocked"
        assert not browser.eval(page, "document.body.dataset.letter"), "cover letter left empty"
        # Old CV selected again: sending must not be offered.
        browser.eval(page, "document.querySelector('[aria-label=\"CV_ancien_2020.pdf\"]').checked = true")
        browser.wait(lambda: "not attached or selected yet" in browser.panel_text(page), "old CV detected")
        browser.click(page, "Suivant")
        browser.wait(lambda: "is not selected" in browser.panel_text(page), "sending blocked")
        assert "Send the application" not in browser.panel_text(page)
        browser.click(page, "Retour")
        browser.wait(lambda: browser.eval(page, "Boolean(document.querySelector('#import'))"), "back to the CV step")
        browser.eval(page, f"document.querySelector('[aria-label=\"{name}\"]').checked = true")
        browser.wait(lambda: "Tailored CV attached" in browser.panel_text(page), "tailored CV selected again")
        browser.click(page, "Suivant")
        browser.wait(lambda: "Send the application" in browser.panel_text(page), "send button in the panel")
        assert not browser.eval(page, "document.body.dataset.sent"), "nothing is sent without a click"
        browser.shot(page, "linkedin-3-send.png")
        assert "Follow the company" in browser.panel_text(page), "follow checkbox not reported"
        browser.eval(page, "document.querySelector('#follow').checked = false")
        browser.wait(lambda: "Follow the company" not in browser.panel_text(page), "warning removed")
        # The review page shows another file: sending is withdrawn.
        browser.eval(page, "document.querySelector('#reviewcv').textContent = 'CV_ancien_2020.pdf'")
        browser.wait(lambda: "is not selected" in browser.panel_text(page), "other CV on the submit page")
        browser.eval(page, f"document.querySelector('#reviewcv').textContent = '{name}'")
        # Once rejected, the CV is only accepted again when the page shows it.
        browser.wait(lambda: "Send the application" in browser.panel_text(page), "sending offered again")
        pdf = browser.eval(page, "document.body.dataset.pdf")
        (OUT / "cv.pdf").write_bytes(base64.b64decode(pdf))
        assert browser.eval(page, "document.querySelector('#applyin-ai').parentElement.id") == "modal", \
            "panel outside the modal dialog: unusable"
        browser.click(page, "Send the application")
        browser.wait(lambda: browser.eval(page, "document.body.dataset.sent") == "1", "sent")
        browser.wait(lambda: browser.eval(worker, "chrome.storage.local.get('history').then(r => r.history?.length)") == 1,
                     "history")

        browser.opened_offers = {t["targetId"] for t in browser.call("Target.getTargets")["targetInfos"]}

        # Indeed: the application continues on smartapply.indeed.com.
        page = check_site(browser, worker, "https://fr.indeed.com/viewjob?jk=abc", "indeed")
        browser.wait(lambda: browser.eval(page, "location.hostname") == "smartapply.indeed.com"
                     and browser.eval(page, "document.body.dataset.cv"), "CV attached on smartapply")
        assert browser.eval(page, "document.querySelector('[name=email]').value") == "camille@example.test"
        browser.wait(lambda: "Send the application" in browser.panel_text(page), "sending offered on Indeed")

        calls = browser.eval(worker, "apiCalls")
        assert browser.eval(worker, "loads") == [{"model": "modele-a", "context_length": 16384}], "model loading"
        linkedin = calls[0]["body"]["messages"][1]["content"]
        assert "Title: Développeur Rust\nCompany: Exemple SA\nLocation: Lyon, France\n" in linkedin, linkedin
        assert "PRESENTATION-ENTREPRISE" not in linkedin, "company description taken for the offer"
        assert all(c["url"] == "http://127.0.0.1:1234/v1/chat/completions" for c in calls), "call leaving the machine"
        assert all(c["body"]["reasoning_effort"] == "none" for c in calls), "reasoning not disabled"
        assert "camille@example.test" not in json.dumps([c["body"] for c in calls]), "contact details sent to the model"
        assert browser.eval(page, "typeof chrome === 'undefined' || !chrome.storage"), "page can access the storage"

        # Profile page: installed models, import of pasted text.
        options = browser.page()
        browser.call("Page.navigate", {"url": f"chrome-extension://{extension_id}/src/options/options.html"}, options)
        browser.wait(lambda: "Camille" in (browser.eval(options, "document.querySelector('#profile')?.value") or ""),
                     "profile shown")
        browser.wait(lambda: "2 text model(s)" in browser.eval(options, "document.querySelector('#server').textContent"),
                     "model list")
        browser.eval(options, "document.querySelector('#cvText').value = 'MARQUE-CV ' + 'Développeuse Rust. '.repeat(20)")
        browser.click(options, "Import this text")
        browser.wait(lambda: "CV imported" in browser.eval(options, "document.querySelector('#status').textContent"),
                     "text import")
        assert "MARQUE-CV" in browser.eval(worker, "apiCalls.at(-1).body.messages[1].content")
        browser.shot(options, "options.png")

        # A CV from a description alone, with no job offer.
        def generate(prompt):
            browser.eval(options, f"document.querySelector('#cvPrompt').value = {json.dumps(prompt)};"
                                  "document.querySelector('#status').textContent = '';")
            browser.click(options, "Generate the CV")
            return browser.wait(lambda: browser.eval(options, "(s => /ready|Could not/.test(s) && s)"
                                                              "(document.querySelector('#status').textContent)"), prompt)

        assert "Describe the CV" in generate("   ")
        assert "CV ready" in generate("CV orienté Rust, sans Docker")
        sent = browser.eval(worker, "apiCalls.at(-1).body.messages[1].content")
        assert "<request>\nCV orienté Rust, sans Docker\n</request>" in sent and "<offer>" not in sent, sent[-300:]
        assert "camille@" not in sent, "contact details sent to the model"
        shown = browser.eval(options, "document.querySelector('#generatedText').textContent")
        changes = browser.eval(options, "document.querySelector('#generatedChanges').textContent")
        assert "API Rust" in shown and "Docker" not in shown and "Docker" in changes, (shown, changes)
        assert browser.eval(options, "(a => a.download.endsWith('.pdf') && a.href.startsWith('blob:'))"
                                     "(document.querySelector('#downloadCv'))")
        browser.shot(options, "prompt-cv.png")
        left_out = browser.eval(options, "import('/src/cv.js').then(m => { const p = " + json.dumps(PROFILE) + ";"
                                "const cv = m.mergeTailored(p, {language: 'en', skills: [], experiences: [],"
                                " hiddenExperiences: [0]}, {}, 6);"
                                "return [cv.experiences.length, p.experiences.length, m.describeChanges(p, cv, [0])]; })")
        assert left_out[0] == left_out[1] - 1 and "Experiences not shown" in " ".join(left_out[2]), left_out

        # Import from the LinkedIn profile address.
        browser.call("Target.setAutoAttach", {"autoAttach": True, "waitForDebuggerOnStart": True, "flatten": True})
        status = lambda: browser.eval(options, "document.querySelector('#status').textContent")

        def import_linkedin(address):
            browser.eval(options, f"document.querySelector('#linkedinUrl').value = {json.dumps(address)};"
                                  "document.querySelector('#status').textContent = '';")
            browser.click(options, "Import from LinkedIn")
            return browser.wait(lambda: status() if "import" in status().lower() else None, address, timeout=90)

        assert "Expected address" in import_linkedin("https://exemple.test/in/moi")
        assert "is not your profile" in import_linkedin("linkedin.com/in/autre")
        before = len(browser.eval(worker, "apiCalls"))
        assert "Profile imported" in import_linkedin("linkedin.com/in/camille-exemple?trk=x"), status()
        calls = browser.eval(worker, "apiCalls")
        # Experience is transcribed on its own, then the rest of the profile.
        assert len(calls) == before + 2
        experience, sent = (call["body"]["messages"][1]["content"] for call in calls[-2:])
        assert "MARQUE-experience" in experience and "SUITE-experience" in experience, experience[:400]
        assert "MARQUE-skills" not in experience and "MARQUE-experience" not in sent, "sections mixed"
        assert "experiences" not in calls[-1]["body"]["response_format"]["json_schema"]["schema"]["properties"]
        sent_all = experience + sent
        for mark in ["MARQUE-INFOS", "SUITE-skills", "MARQUE-languages", "MARQUE-CONTACT"]:
            assert mark in sent, f"{mark} missing: " + sent[sent.find("## Skills"):][:400]
        assert not any(m in sent_all for m in ["MARQUE-TIERS", "MARQUE-ACTIVITE", "MARQUE-PIED"]), "off-topic text sent"
        imported = json.loads(browser.eval(options, "document.querySelector('#profile').value"))
        assert imported["linkedin"] == ME and imported["website"] == "https://github.com/camille-exemple", imported
        assert imported["links"] == ["https://camille.example.test/portfolio"], imported["links"]
        pages = [t for t in browser.call("Target.getTargets")["targetInfos"] if "/in/" in t["url"]]
        assert not pages, "reading tab not closed"

        check_watch(browser, worker, extension_id)
        check_filters(browser, worker, extension_id)

        assert not browser.errors, browser.errors
        check_french(Browser)
        print(f"OK — LinkedIn, Indeed, profile page and French locale. Screenshots: {OUT}")
    finally:
        browser.close()


if __name__ == "__main__":
    main()
