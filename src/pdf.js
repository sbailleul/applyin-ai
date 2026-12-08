// Dependency-free PDF generator: A4, standard fonts, selectable text (readable by applicant tracking systems).
import { linksOf } from './links.js';
import { logoFor } from './logos.js';
import { titlesFor } from './titles.js';

const W = 595;
const H = 842;

// Official advance widths (thousandths of the font size) of characters 32 to 126.
const widths = (list) => list.split(' ').map(Number);
const FONTS = {
  sans: { id: 'F1', base: 'Helvetica', special: { '•': 350, '–': 556, '—': 1000, '’': 222, '…': 1000, 'œ': 944, '€': 556 },
    w: widths('278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584') },
  sansBold: { id: 'F2', base: 'Helvetica-Bold', special: { '•': 350, '–': 556, '—': 1000, '’': 278, '…': 1000, 'œ': 944, '€': 556 },
    w: widths('278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584') },
  serif: { id: 'F3', base: 'Times-Roman', special: { '•': 350, '–': 500, '—': 1000, '’': 333, '…': 1000, 'œ': 722, '€': 500 },
    w: widths('250 333 408 500 500 833 778 180 333 333 500 564 250 333 250 278 500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444 921 722 667 667 722 611 556 722 722 333 389 722 611 889 722 722 556 722 667 556 611 722 722 944 722 722 611 333 278 333 469 500 333 444 500 444 500 444 333 500 500 278 278 500 278 778 500 500 500 500 333 389 278 500 500 722 500 500 444 480 200 480 541') },
  serifBold: { id: 'F4', base: 'Times-Bold', special: { '•': 350, '–': 500, '—': 1000, '’': 333, '…': 1000, 'œ': 722, '€': 500 },
    w: widths('250 333 555 500 500 1000 833 278 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 930 722 667 722 722 667 611 778 778 389 500 778 667 944 722 778 611 778 722 556 667 722 722 1000 722 722 667 333 278 333 581 500 333 500 556 444 556 444 333 500 556 278 333 556 278 833 556 500 556 556 444 389 333 556 500 722 500 500 444 394 220 394 520') },
};

// WinAnsiEncoding characters outside Latin-1.
const WIN_ANSI = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, 'Œ': 0x8c, '‘': 0x91, '’': 0x92,
  '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, 'œ': 0x9c, 'Ÿ': 0x9f };

const normalize = (text) => String(text ?? '').normalize('NFC').replace(/\s+/g, ' ');

function encode(text) {
  let out = '';
  for (const char of normalize(text)) {
    const code = WIN_ANSI[char] ?? char.codePointAt(0);
    if (code > 255) { out += '?'; continue; }
    const byte = String.fromCharCode(code);
    out += '\\()'.includes(byte) ? `\\${byte}` : byte;
  }
  return out;
}

export function textWidth(text, font, size, spacing = 0) {
  const { w, special } = FONTS[font];
  let total = 0;
  let count = 0;
  for (const char of normalize(text)) {
    // An accented letter is as wide as its base letter.
    const code = char.normalize('NFD').charCodeAt(0);
    total += special[char] ?? w[code - 32] ?? 556;
    count++;
  }
  return (total * size) / 1000 + count * spacing;
}

export function wrap(text, font, size, maxWidth) {
  const lines = [];
  let line = '';
  for (let word of normalize(text).split(' ').filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (textWidth(candidate, font, size) <= maxWidth) { line = candidate; continue; }
    if (line) lines.push(line);
    // A word wider than the line (URL) is split.
    while (word.length > 1 && textWidth(word, font, size) > maxWidth) {
      let cut = word.length - 1;
      while (cut > 1 && textWidth(word.slice(0, cut), font, size) > maxWidth) cut--;
      lines.push(word.slice(0, cut));
      word = word.slice(cut);
    }
    line = word;
  }
  if (line) lines.push(line);
  return lines;
}

const rgb = (hex) => [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).join(' ');

/** Pages being composed. Backgrounds are always painted before the text. */
class Doc {
  constructor(background) {
    this.background = background;
    this.pages = [];
    this.page(0);
  }

  page(index) {
    while (this.pages.length <= index) {
      const page = { back: [], front: [] };
      this.pages.push(page);
      this.background?.(this, this.pages.length - 1);
    }
    return this.pages[index];
  }

  rect(index, x, y, width, height, color) {
    this.page(index).back.push(`${rgb(color)} rg ${x} ${y.toFixed(1)} ${width.toFixed(1)} ${height} re f`);
  }

  line(index, x1, x2, y, color, thickness = 0.6) {
    this.page(index).back.push(`${rgb(color)} RG ${thickness} w ${x1} ${y.toFixed(1)} m ${x2.toFixed(1)} ${y.toFixed(1)} l S`);
  }

  text(index, x, y, value, { font = 'sans', size = 10, color = '#222222', spacing = 0 } = {}) {
    this.page(index).front.push(
      `BT /${FONTS[font].id} ${size} Tf ${rgb(color)} rg ${spacing} Tc ${x.toFixed(1)} ${y.toFixed(1)} Td (${encode(value)}) Tj ET`);
  }

  /** Vector logo of side `size`, with its bottom left corner at (x, y). */
  logo(index, x, y, size, path, color) {
    const scale = (size / 24).toFixed(4);
    this.page(index).front.push(`q ${rgb(color)} rg ${scale} 0 0 -${scale} ${x.toFixed(1)} ${(y + size).toFixed(1)} cm ${path} f Q`);
  }

  /** Returns the file as a binary string (one character = one byte). */
  toString() {
    const fonts = Object.values(FONTS);
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', ''];
    for (const font of fonts) {
      objects.push(`<< /Type /Font /Subtype /Type1 /BaseFont /${font.base} /Encoding /WinAnsiEncoding >>`);
    }
    const resources = fonts.map((font, i) => `/${font.id} ${i + 3} 0 R`).join(' ');
    const kids = this.pages.map(({ back, front }) => {
      const content = [...back, ...front].join('\n');
      objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
      objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] ` +
        `/Resources << /Font << ${resources} >> >> /Contents ${objects.length} 0 R >>`);
      return `${objects.length} 0 R`;
    });
    objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;

    let pdf = '%PDF-1.4\n';
    const offsets = objects.map((body, i) => {
      const offset = pdf.length;
      pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
      return offset;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return pdf;
  }
}

/** A column that fills top to bottom and moves to the next page by itself. */
class Column {
  constructor(doc, x, width, top, { bottom = 48, nextTop = H - 52 } = {}) {
    Object.assign(this, { doc, x, width, y: top, bottom, nextTop, index: 0 });
  }

  gap(height) { this.y -= height; }

  /** Starts a new page if the requested height is not left (avoids orphan headings). */
  ensure(height) {
    if (this.y - height >= this.bottom) return;
    this.index++;
    this.doc.page(this.index);
    this.y = this.nextTop;
  }

  /** Writes a wrapped paragraph. `align`: left, center. */
  paragraph(value, style = {}) {
    const { font = 'sans', size = 10, leading = 1.38, indent = 0, align = 'left', bullet = null } = style;
    wrap(value, font, size, this.width - indent).forEach((line, i) => {
      this.ensure(size * leading);
      this.y -= size * leading;
      const x = align === 'center' ? this.x + (this.width - textWidth(line, font, size)) / 2 : this.x + indent;
      if (bullet && i === 0) this.doc.text(this.index, this.x + indent - 10, this.y, bullet.char, { ...style, color: bullet.color });
      this.doc.text(this.index, x, this.y, line, style);
    });
  }

  /** Text on the left and a right-aligned detail on the same line, if it fits. */
  row(left, right, leftStyle, rightStyle) {
    const rightWidth = right ? textWidth(right, rightStyle.font ?? 'sans', rightStyle.size) : 0;
    const fits = rightWidth < this.width * 0.45;
    const lines = wrap(left, leftStyle.font, leftStyle.size, this.width - (fits ? rightWidth + 12 : 0));
    lines.forEach((line, i) => {
      this.ensure(leftStyle.size * 1.38);
      this.y -= leftStyle.size * 1.38;
      this.doc.text(this.index, this.x, this.y, line, leftStyle);
      if (i === 0 && right && fits) this.doc.text(this.index, this.x + this.width - rightWidth, this.y, right, rightStyle);
    });
    if (right && !fits) this.paragraph(right, rightStyle);
  }
}

const full = (cv) => `${cv.firstName ?? ''} ${cv.lastName ?? ''}`.trim();
const period = (item) => [item.start, item.end].filter(Boolean).join(' – ');
const join = (items, separator) => items.filter(Boolean).join(separator);
const has = (list) => Array.isArray(list) && list.length > 0;

/** Skills in a row, each preceded by its logo; returns false if none has one. */
function logoFlow(col, skills, style, color) {
  if (!skills.some(logoFor)) return false;
  const { size, font = 'sans' } = style;
  const height = size * 1.75;
  let x = col.x;
  col.ensure(height);
  col.gap(height);
  for (const skill of skills) {
    const path = logoFor(skill);
    const lead = path ? size + 4 : 0;
    const label = wrap(skill, font, size, col.width - lead)[0] ?? '';
    const width = lead + textWidth(label, font, size);
    if (x > col.x && x + width > col.x + col.width) {
      x = col.x;
      col.ensure(height);
      col.gap(height);
    }
    if (path) col.doc.logo(col.index, x, col.y - size * 0.15, size, path, color);
    col.doc.text(col.index, x + lead, col.y, label, style);
    x += width + 13;
  }
  return true;
}

/** Email, phone and city on one side, links on the other. */
const contactGroups = (cv) => [
  [cv.email, cv.phone, cv.city].filter(Boolean).map((label) => ({ label, logo: null })),
  linksOf(cv),
];

/** Lays contact items out in rows no wider than `width`. Nothing is ever cut off: a long address wraps. */
function contactRows(items, { font, size }, width, separator) {
  const gap = textWidth(separator, font, size);
  const rows = [];
  for (const { label, logo } of items) {
    const lead = logo ? size + 3 : 0;
    wrap(label, font, size, width - lead).forEach((text, i) => {
      const part = { text, logo: i ? null : logo, lead, width: lead + textWidth(text, font, size) };
      const row = rows.at(-1);
      if (!i && row && row.width + gap + part.width <= width) {
        row.parts.push(part);
        row.width += gap + part.width;
      } else rows.push({ parts: [part], width: part.width });
    });
  }
  return rows;
}

function drawRow(doc, index, row, x, y, style, separator) {
  row.parts.forEach((part, i) => {
    if (i) {
      doc.text(index, x, y, separator, style);
      x += textWidth(separator, style.font, style.size);
    }
    if (part.logo) doc.logo(index, x, y - style.size * 0.12, style.size, part.logo, style.color);
    doc.text(index, x + part.lead, y, part.text, style);
    x += part.width;
  });
}

// ---- Classic: serif, centred, plain ---------------------------------

function classic(cv) {
  const titles = titlesFor(cv);
  const doc = new Doc();
  const col = new Column(doc, 62, W - 124, H - 46);
  const ink = '#1c1c1c';
  const soft = '#555555';
  const body = { font: 'serif', size: 10.5, color: ink };

  col.paragraph(full(cv), { font: 'serif', size: 26, color: ink, align: 'center', leading: 1.2 });
  col.paragraph(cv.headline, { font: 'serif', size: 12.5, color: soft, align: 'center' });
  col.gap(4);
  const contact = { font: 'serif', size: 9.5, color: soft };
  for (const row of contactGroups(cv).flatMap((items) => contactRows(items, contact, col.width, '  |  '))) {
    col.gap(13);
    drawRow(doc, col.index, row, col.x + (col.width - row.width) / 2, col.y, contact, '  |  ');
  }

  const section = (title) => {
    col.ensure(60);
    col.gap(12);
    col.paragraph(title.toUpperCase(), { font: 'serifBold', size: 10.5, color: ink, spacing: 1.2 });
    col.gap(5);
    doc.line(col.index, col.x, col.x + col.width, col.y, ink, 0.7);
    col.gap(3);
  };

  if (cv.summary) { section(titles.profile); col.paragraph(cv.summary, body); }
  if (has(cv.experiences)) {
    section(titles.workExperience);
    cv.experiences.forEach((e, i) => {
      col.ensure(50);
      if (i) col.gap(7);
      col.row(e.title, period(e), { font: 'serifBold', size: 11, color: ink }, { font: 'serif', size: 9.5, color: soft });
      col.paragraph(join([e.company, e.location], ', '), { font: 'serif', size: 10.5, color: soft });
      for (const b of e.bullets ?? []) col.paragraph(b, { ...body, indent: 14, bullet: { char: '•', color: ink } });
    });
  }
  if (has(cv.education)) {
    section(titles.education);
    for (const e of cv.education) {
      col.row(e.degree, period(e), { font: 'serifBold', size: 10.5, color: ink }, { font: 'serif', size: 9.5, color: soft });
      col.paragraph(e.school, { font: 'serif', size: 10.5, color: soft });
    }
  }
  if (has(cv.skills)) {
    section(titles.skills);
    if (!logoFlow(col, cv.skills, body, ink)) col.paragraph(cv.skills.join('  •  '), body);
  }
  if (has(cv.languages)) { section(titles.languages); col.paragraph(cv.languages.join('  •  '), body); }
  return doc;
}

// ---- Modern: coloured header, skills as tags ----------------------

function modern(cv) {
  const titles = titlesFor(cv);
  const accent = '#1f4fbf';
  const ink = '#1d2433';
  const soft = '#667085';
  const contact = { font: 'sans', size: 9, color: '#ffffff' };
  const rows = contactGroups(cv).flatMap((items) => contactRows(items, contact, W - 96, '  ·  '));
  // The header grows with the contact details.
  const band = 128 + Math.max(0, rows.length - 2) * 13;
  const doc = new Doc((d, index) => {
    if (index === 0) d.rect(0, 0, H - band, W, band, '#152a5c');
    else d.rect(index, 0, H - 8, W, 8, '#152a5c');
  });

  doc.text(0, 48, H - 56, full(cv), { font: 'sansBold', size: 26, color: '#ffffff' });
  doc.text(0, 48, H - 78, wrap(cv.headline, 'sans', 12.5, W - 96)[0] ?? '', { size: 12.5, color: '#c9d7ff' });
  rows.forEach((row, i) => drawRow(doc, 0, row, 48, H - 102 - i * 13, contact, '  ·  '));

  const col = new Column(doc, 48, W - 96, H - band - 8);
  const body = { size: 10, color: ink };
  const section = (title) => {
    col.ensure(62);
    col.gap(14);
    col.paragraph(title.toUpperCase(), { font: 'sansBold', size: 10.5, color: accent, spacing: 0.8 });
    col.gap(5);
    doc.line(col.index, col.x, col.x + 28, col.y, accent, 2.2);
    col.gap(3);
  };

  if (cv.summary) { section(titles.profile); col.paragraph(cv.summary, body); }
  if (has(cv.skills)) {
    section(titles.skills);
    col.gap(4);
    let x = col.x;
    col.gap(16);
    for (const skill of cv.skills) {
      const path = logoFor(skill);
      const lead = path ? 13 : 0;
      const label = wrap(skill, 'sans', 9, col.width - 16 - lead)[0] ?? '';
      const width = textWidth(label, 'sans', 9) + 16 + lead;
      if (x + width > col.x + col.width) {
        x = col.x;
        col.ensure(21);
        col.gap(21);
      }
      doc.rect(col.index, x, col.y - 5, width, 17, '#e8eefc');
      if (path) doc.logo(col.index, x + 7, col.y - 1.5, 9.5, path, '#173a8f');
      doc.text(col.index, x + 8 + lead, col.y, label, { size: 9, color: '#173a8f' });
      x += width + 5;
    }
    col.gap(5);
  }
  if (has(cv.experiences)) {
    section(titles.experience);
    cv.experiences.forEach((e, i) => {
      col.ensure(52);
      if (i) col.gap(9);
      col.row(e.title, period(e), { font: 'sansBold', size: 11, color: ink }, { size: 9, color: soft });
      col.paragraph(join([e.company, e.location], '  ·  '), { size: 9.5, color: accent });
      col.gap(2);
      for (const b of e.bullets ?? []) col.paragraph(b, { ...body, indent: 12, bullet: { char: '•', color: accent } });
    });
  }
  if (has(cv.education)) {
    section(titles.education);
    for (const e of cv.education) {
      col.row(e.degree, period(e), { font: 'sansBold', size: 10, color: ink }, { size: 9, color: soft });
      col.paragraph(e.school, { size: 9.5, color: soft });
    }
  }
  if (has(cv.languages)) { section(titles.languages); col.paragraph(cv.languages.join('  ·  '), body); }
  return doc;
}

// ---- Sidebar: landmarks in a side band, story on the right ---------------

function sidebar(cv) {
  const titles = titlesFor(cv);
  const accent = '#0f766e';
  const ink = '#1f2937';
  const soft = '#6b7280';
  const doc = new Doc((d, index) => d.rect(index, 0, 0, 190, H, '#eef5f4'));
  const side = new Column(doc, 24, 144, H - 40);
  const main = new Column(doc, 216, W - 216 - 36, H - 40);

  main.paragraph(full(cv), { font: 'sansBold', size: 24, color: ink, leading: 1.2 });
  main.paragraph(cv.headline, { size: 12.5, color: accent });

  const title = (col, label) => {
    col.ensure(54);
    col.gap(14);
    col.paragraph(label.toUpperCase(), { font: 'sansBold', size: 9.5, color: accent, spacing: 1 });
    col.gap(5);
    doc.line(col.index, col.x, col.x + col.width, col.y, '#b9d6d2', 0.8);
    col.gap(3);
  };
  const small = { size: 9, color: ink };

  title(side, titles.contact);
  for (const { label, logo } of contactGroups(cv).flat()) {
    side.ensure(small.size * 1.38);
    if (logo) doc.logo(side.index, side.x, side.y - small.size * 1.5, small.size, logo, accent);
    side.paragraph(label, { ...small, indent: logo ? 13 : 0 });
    side.gap(3);
  }
  if (has(cv.skills)) {
    title(side, titles.skills);
    // The logo replaces the bullet; every line keeps the same indent.
    for (const skill of cv.skills) {
      const path = logoFor(skill);
      side.ensure(small.size * 1.38 + 1.5);
      side.gap(1.5);
      if (path) doc.logo(side.index, side.x, side.y - small.size * 1.38 - 1, 9, path, accent);
      side.paragraph(skill, { ...small, indent: 14, bullet: path ? null : { char: '•', color: accent } });
    }
  }
  if (has(cv.languages)) {
    title(side, titles.languages);
    for (const language of cv.languages) side.paragraph(language, small);
  }
  if (has(cv.education)) {
    title(side, titles.education);
    for (const e of cv.education) {
      side.paragraph(e.degree, { ...small, font: 'sansBold' });
      side.paragraph(e.school, small);
      side.paragraph(period(e), { size: 8.5, color: soft });
      side.gap(5);
    }
  }

  if (cv.summary) { title(main, titles.profile); main.paragraph(cv.summary, { size: 10, color: ink }); }
  if (has(cv.experiences)) {
    title(main, titles.experience);
    cv.experiences.forEach((e, i) => {
      main.ensure(52);
      if (i) main.gap(9);
      main.paragraph(e.title, { font: 'sansBold', size: 11, color: ink });
      main.paragraph(join([e.company, e.location], '  ·  '), { size: 9.5, color: accent });
      main.paragraph(period(e), { size: 8.5, color: soft });
      main.gap(2);
      for (const b of e.bullets ?? []) main.paragraph(b, { size: 10, color: ink, indent: 12, bullet: { char: '•', color: accent } });
    });
  }
  return doc;
}

// ---- Editorial: headings in the margin, lots of space -------------------------

function editorial(cv) {
  const titles = titlesFor(cv);
  const accent = '#b4451f';
  const ink = '#201c1a';
  const soft = '#7a706b';
  const doc = new Doc((d, index) => d.rect(index, 0, H - 7, W, 7, accent));
  const col = new Column(doc, 168, W - 168 - 48, H - 50);

  doc.text(0, 48, H - 70, full(cv), { font: 'serifBold', size: 30, color: ink });
  doc.text(0, 48, H - 91, wrap(cv.headline, 'serif', 14, W - 96)[0] ?? '', { font: 'serif', size: 14, color: accent });
  const contact = { font: 'sans', size: 9, color: soft };
  const rows = contactGroups(cv).flatMap((items) => contactRows(items, contact, W - 96, '   /   '));
  rows.forEach((row, i) => drawRow(doc, 0, row, 48, H - 111 - i * 13, contact, '   /   '));
  col.y = H - 134 - Math.max(0, rows.length - 2) * 13;

  const section = (label) => {
    col.ensure(60);
    col.gap(10);
    doc.line(col.index, 48, W - 48, col.y, '#e3d9d3', 0.8);
    col.gap(8);
    // The heading shares the first line of its content.
    doc.text(col.index, 48, col.y - 13.8, label.toUpperCase(), { font: 'sansBold', size: 8.5, color: accent, spacing: 1.1 });
  };
  const body = { size: 10, color: ink, leading: 1.45 };

  if (cv.summary) { section(titles.profile); col.paragraph(cv.summary, { font: 'serif', size: 11.5, color: ink, leading: 1.42 }); }
  if (has(cv.experiences)) {
    section(titles.experience);
    cv.experiences.forEach((e, i) => {
      col.ensure(55);
      if (i) col.gap(10);
      col.row(e.title, period(e), { font: 'serifBold', size: 12, color: ink }, { size: 8.5, color: soft });
      col.paragraph(join([e.company, e.location], ', '), { size: 9.5, color: soft });
      col.gap(3);
      for (const b of e.bullets ?? []) col.paragraph(b, { ...body, indent: 12, bullet: { char: '–', color: accent } });
    });
  }
  if (has(cv.skills)) {
    section(titles.skills);
    if (!logoFlow(col, cv.skills, body, accent)) col.paragraph(cv.skills.join('  ·  '), body);
  }
  if (has(cv.education)) {
    section(titles.education);
    for (const e of cv.education) {
      col.row(e.degree, period(e), { font: 'serifBold', size: 11, color: ink }, { size: 8.5, color: soft });
      col.paragraph(e.school, { size: 9.5, color: soft });
    }
  }
  if (has(cv.languages)) { section(titles.languages); col.paragraph(cv.languages.join('  ·  '), body); }
  return doc;
}

export const DESIGNS = {
  modern: { render: modern },
  classic: { render: classic },
  sidebar: { render: sidebar },
  editorial: { render: editorial },
};
export const DEFAULT_DESIGN = 'modern';

export function buildPdf(cv, design = DEFAULT_DESIGN) {
  return (DESIGNS[design] ?? DESIGNS[DEFAULT_DESIGN]).render(cv).toString();
}
