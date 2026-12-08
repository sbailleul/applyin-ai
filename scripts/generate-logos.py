#!/usr/bin/env python3
"""Generates src/logos.js from the Simple Icons set (CC0), in Iconify format.

    python3 -I scripts/generate-logos.py path/to/@iconify-json/simple-icons/icons.json

SVG paths are converted here into PDF path operators: the extension has nothing to parse.
"""
import json, math, re, sys
from pathlib import Path

# Icon -> skill names that designate it (compared without spaces, dots or dashes).
# Certain matches only: when in doubt, the skill gets no logo.
NAMES = {
    "react": "React|React.js|ReactJS|React Native", "angular": "Angular", "angularjs": "AngularJS",
    "typescript": "TypeScript", "javascript": "JavaScript|JS", "dotnet": ".NET|.NET Framework|.NET Core|dotNet|ASP.NET|ASP.NET Core",
    "csharp": "C#", "openjdk": "Java|Java SE", "spring": "Spring|Spring Framework", "springboot": "Spring Boot",
    "nestjs": "NestJS", "nodedotjs": "Node|Node.js", "vuedotjs": "Vue|Vue.js", "nextdotjs": "Next.js", "svelte": "Svelte",
    "docker": "Docker", "kubernetes": "Kubernetes|K8s", "terraform": "Terraform", "ansible": "Ansible", "helm": "Helm",
    "podman": "Podman", "git": "Git", "github": "GitHub", "gitlab": "GitLab|GitLab CI", "githubactions": "GitHub Actions",
    "jenkins": "Jenkins", "argo": "Argo|ArgoCD", "jfrog": "JFrog|Artifactory", "playwright": "Playwright",
    "vitest": "Vitest", "jest": "Jest", "cypress": "Cypress", "selenium": "Selenium", "postgresql": "PostgreSQL|Postgres",
    "mysql": "MySQL", "mariadb": "MariaDB", "mongodb": "MongoDB", "redis": "Redis", "sqlite": "SQLite",
    "microsoftsqlserver": "SQL Server|Microsoft SQL Server|MSSQL", "microsoftazure": "Azure|Microsoft Azure|Service Azure Kubernetes (AKS)",
    "azuredevops": "Azure DevOps", "amazonwebservices": "AWS|Amazon Web Services", "googlecloud": "GCP|Google Cloud",
    "apache": "Apache", "nginx": "Nginx", "apachekafka": "Kafka|Apache Kafka", "apachemaven": "Maven|Apache Maven",
    "gradle": "Gradle", "linux": "Linux", "debian": "Debian", "ubuntu": "Ubuntu", "php": "PHP", "python": "Python",
    "rust": "Rust", "go": "Go|Golang", "kotlin": "Kotlin", "swift": "Swift", "c": "C|C (Programming Language)",
    "cplusplus": "C++", "html5": "HTML|HTML5", "css": "CSS|CSS3", "sass": "Sass|SCSS", "tailwindcss": "Tailwind|Tailwind CSS",
    "graphql": "GraphQL", "rabbitmq": "RabbitMQ", "elasticsearch": "Elasticsearch", "grafana": "Grafana",
    "prometheus": "Prometheus", "symfony": "Symfony", "laravel": "Laravel", "django": "Django", "flask": "Flask",
    "fastapi": "FastAPI", "express": "Express|Express.js", "figma": "Figma", "jira": "Jira", "confluence": "Confluence",
    "firebase": "Firebase", "vite": "Vite", "webpack": "Webpack", "npm": "npm", "pnpm": "pnpm",
    "sonarqubeserver": "SonarQube", "keycloak": "Keycloak",
}

# Sites whose logo is put in front of a link (see src/links.js).
SITES = ("github gitlab bitbucket codeberg linkedin stackoverflow medium devdotto hashnode substack x bluesky mastodon "
         "youtube instagram facebook behance dribbble codepen npm pypi docker kaggle huggingface leetcode malt").split()

NUMBER = re.compile(r"[\s,]*([+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?)")
COMMAND = re.compile(r"[\s,]*([MmZzLlHhVvCcSsQqTtAa])")
FLAG = re.compile(r"[\s,]*([01])")


def arc(x1, y1, rx, ry, angle, large, sweep, x2, y2):
    """SVG arc converted to Bézier curves (appendix F of the SVG specification)."""
    if (x1, y1) == (x2, y2):
        return []
    rx, ry = abs(rx), abs(ry)
    if not rx or not ry:
        return [(x1, y1, x2, y2, x2, y2)]
    phi = math.radians(angle)
    cos, sin = math.cos(phi), math.sin(phi)
    dx, dy = (x1 - x2) / 2, (y1 - y2) / 2
    px, py = cos * dx + sin * dy, -sin * dx + cos * dy
    scale = px * px / (rx * rx) + py * py / (ry * ry)
    if scale > 1:
        rx, ry = rx * math.sqrt(scale), ry * math.sqrt(scale)
    top = rx * rx * ry * ry - rx * rx * py * py - ry * ry * px * px
    factor = math.sqrt(max(0, top / (rx * rx * py * py + ry * ry * px * px)))
    if large == sweep:
        factor = -factor
    cxp, cyp = factor * rx * py / ry, -factor * ry * px / rx
    cx, cy = cos * cxp - sin * cyp + (x1 + x2) / 2, sin * cxp + cos * cyp + (y1 + y2) / 2
    start = math.atan2((py - cyp) / ry, (px - cxp) / rx)
    delta = math.atan2((-py - cyp) / ry, (-px - cxp) / rx) - start
    if sweep and delta < 0:
        delta += 2 * math.pi
    elif not sweep and delta > 0:
        delta -= 2 * math.pi
    count = max(1, math.ceil(abs(delta) / (math.pi / 2) - 1e-9))
    step = delta / count
    k = 4 / 3 * math.tan(step / 4)
    point = lambda u, v: (cx + cos * rx * u - sin * ry * v, cy + sin * rx * u + cos * ry * v)
    curves = []
    for i in range(count):
        a, b = start + i * step, start + (i + 1) * step
        curves.append((*point(math.cos(a) - k * math.sin(a), math.sin(a) + k * math.cos(a)),
                       *point(math.cos(b) + k * math.sin(b), math.sin(b) - k * math.cos(b)),
                       *point(math.cos(b), math.sin(b))))
    return curves


def to_pdf(d):
    out, pos, command = [], 0, ""
    x = y = startx = starty = 0.0
    cubic = quad = None  # last control point, for S and T

    def read(pattern=NUMBER):
        nonlocal pos
        match = pattern.match(d, pos)
        if not match:
            raise ValueError(f"unreadable path at {pos}: {d[pos:pos + 20]!r}")
        pos = match.end()
        return float(match.group(1))

    fmt = lambda *values: " ".join(f"{round(v, 3):g}" for v in values)

    def curve(*c):
        out.append(f"{fmt(*c)} c")

    while d[pos:].strip(" ,\n\t"):
        match = COMMAND.match(d, pos)
        if match:
            command, pos = match.group(1), match.end()
        elif command in "Mm":
            command = "l" if command == "m" else "L"  # following coordinates are line segments
        kind, rel = command.upper(), command.islower()
        ox, oy = (x, y) if rel else (0.0, 0.0)
        next_cubic = next_quad = None
        if kind == "Z":
            out.append("h")
            x, y = startx, starty
        elif kind == "M":
            x, y = read() + ox, read() + oy
            startx, starty = x, y
            out.append(f"{fmt(x, y)} m")
        elif kind in "LHV":
            if kind == "H":
                x = read() + ox
            elif kind == "V":
                y = read() + oy
            else:
                x, y = read() + ox, read() + oy
            out.append(f"{fmt(x, y)} l")
        elif kind in "CS":
            if kind == "C":
                c1 = (read() + ox, read() + oy)
            else:
                c1 = (2 * x - cubic[0], 2 * y - cubic[1]) if cubic else (x, y)
            c2 = (read() + ox, read() + oy)
            x, y = read() + ox, read() + oy
            curve(*c1, *c2, x, y)
            next_cubic = c2
        elif kind in "QT":
            if kind == "Q":
                q = (read() + ox, read() + oy)
            else:
                q = (2 * x - quad[0], 2 * y - quad[1]) if quad else (x, y)
            ex, ey = read() + ox, read() + oy
            curve(x + 2 / 3 * (q[0] - x), y + 2 / 3 * (q[1] - y), ex + 2 / 3 * (q[0] - ex), ey + 2 / 3 * (q[1] - ey), ex, ey)
            x, y, next_quad = ex, ey, q
        elif kind == "A":
            rx, ry, angle = read(), read(), read()
            large, sweep = read(FLAG), read(FLAG)
            ex, ey = read() + ox, read() + oy
            for c in arc(x, y, rx, ry, angle, large, sweep, ex, ey):
                curve(*c)
            x, y = ex, ey
        cubic, quad = next_cubic, next_quad
    return " ".join(out)


def main():
    data = json.loads(Path(sys.argv[1]).read_text())
    plain = lambda name: re.sub(r"[\s.\-]", "", name.lower())
    paths, names = {}, {}
    for slug in [*NAMES, *SITES]:
        wanted = NAMES.get(slug, "")
        body = data["icons"].get(slug, {}).get("body", "")
        found = re.findall(r'<path fill="currentColor" d="([MmZzLlHhVvCcSsQqTtAa0-9eE+\-.,\s]+)"\s*/>', body)
        if not found:
            print("no path:", slug)
            continue
        paths[slug] = " ".join(to_pdf(d) for d in found)
        for name in filter(None, wanted.split("|")):
            names[plain(name)] = slug
    target = Path(__file__).resolve().parent.parent / "src" / "logos.js"
    target.write_text(
        "// Generated by scripts/generate-logos.py: do not edit by hand.\n"
        "// Paths from Simple Icons (CC0). Trademarks remain the property of their owners.\n"
        f"const NAMES = {json.dumps(names, ensure_ascii=False)};\n"
        f"const PATHS = {json.dumps(paths)};\n\n"
        "/** PDF path (24 × 24 box, vertical axis pointing down) of a skill's logo, or null. */\n"
        "export function logoFor(skill) {\n"
        "  const name = String(skill ?? '').toLowerCase().replace(/[\\s.\\-]/g, '');\n"
        "  return Object.hasOwn(NAMES, name) ? PATHS[NAMES[name]] : null;\n"
        "}\n\n"
        "/** PDF path of the logo of a site, by Simple Icons name, or null. */\n"
        "export const siteLogo = (slug) => PATHS[slug] ?? null;\n")
    print(f"{len(paths)} logos, {len(names)} names, {target.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
