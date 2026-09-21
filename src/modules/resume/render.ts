import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { findChrome } from "@/lib/chrome";
import {
  AlignmentType,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
} from "docx";
import type { ArchetypeKey, MasterResume } from "./master";

export interface JdTailor {
  /** lowercased skill names the JD matched (from get_proof_for_jd) */
  skillNames: string[];
  /** project names whose features the JD matched */
  projectNames: string[];
  /** the JD's own text — used to score/order projects and bullets by real
   *  content overlap, not just the knowledge-graph's synced-feature index
   *  (which only "sees" projects that got a portfolio card; a project with
   *  no card can still be the JD's best match on its actual bullet text). */
  jdText?: string;
}

/** One piece of the header contact line — plain text (location, email,
 *  phone) or a real hyperlink (github/linkedin): `text` is the short label
 *  shown, `url` (when set) is what it actually links to. Kept structured
 *  rather than a pre-joined string so every render target (md/html/docx)
 *  can make github/linkedin genuinely clickable instead of unlinked plain
 *  text next to it. */
export interface ContactSegment {
  text: string;
  url?: string;
}

export interface ResumeModel {
  name: string;
  title: string;
  contactLine: ContactSegment[];
  summary: string;
  skills: { label: string; items: string[] }[];
  experience: MasterResume["experience"];
  projects: {
    name: string;
    /** company of the Experience entry this renders inside, if any */
    nestUnder?: string | null;
    oneLiner: string;
    /** each bullet with its resolved portfolio-card link (null when no real
     *  shipped feature backs it) — so the claim right next to it is
     *  verifiable, not just asserted. Rendered as a short "(proof)" hyperlink,
     *  never a spelled-out URL. */
    bullets: { text: string; link: Link | null }[];
    tech: string[];
    repoUrl: string | null;
    repoUrl2?: string | null;
    docUrl?: string | null;
    docLabel?: string;
    liveUrl?: string | null;
  }[];
  education: MasterResume["education"];
  archetypeLabel: string;
  tailoredTo: string | null;
}

const has = (set: Set<string>, s: string) => set.has(s.toLowerCase());

/** One short, real hyperlink per bullet/repo instead of a spelled-out URL —
 *  spelling out a ~80-char URL after every line is both bad taste (no resume
 *  reads that way) and the single biggest driver of page overflow; a real
 *  <a>/ExternalHyperlink with a 2-4 word label is the industry-standard way
 *  to cite a link and is exactly as ATS-safe as plain text. */
export interface Link {
  label: string;
  url: string;
}

/** The Tech-line's link set for a project — case study, then a live
 *  deployment, then code, in that order: what it does, then let a recruiter
 *  actually use it, then how it's built. One or two repo links are labeled
 *  to distinguish them when a project entry merges two repos (e.g. Platform
 *  Infra/GitOps); `docUrl` is an external write-up for a project with no
 *  synced portfolio page to link bullets into (e.g. a Notion case study). */
function repoLinks(p: {
  repoUrl: string | null;
  repoUrl2?: string | null;
  docUrl?: string | null;
  docLabel?: string;
  liveUrl?: string | null;
}): Link[] {
  const links: Link[] = [];
  if (p.docUrl) links.push({ label: p.docLabel ?? "Case study", url: p.docUrl });
  if (p.liveUrl) links.push({ label: "Live", url: p.liveUrl });
  if (p.repoUrl) links.push({ label: p.repoUrl2 ? "Infra repo" : "GitHub", url: p.repoUrl });
  if (p.repoUrl2) links.push({ label: "GitOps repo", url: p.repoUrl2 });
  return links;
}

/** Reorder `items` so JD-matched ones come first, order otherwise preserved. */
function hoist(items: string[], jd: Set<string>): string[] {
  if (jd.size === 0) return items;
  const lead: string[] = [];
  const rest: string[] = [];
  for (const it of items) (has(jd, it) ? lead : rest).push(it);
  return [...lead, ...rest];
}

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "for", "with", "that", "this", "from",
  "into", "per", "are", "was", "were", "been", "has", "have", "will",
  "using", "use", "via", "our", "your", "you", "we", "to", "of", "in", "on",
  "at", "by", "as", "is", "it", "its", "be", "not", "also", "who", "what",
  "how", "when", "where", "which", "their", "them", "all", "any", "can",
  "new", "one", "two", "more", "most", "other", "such", "than", "then",
  "these", "those", "about", "if", "you're",
]);

/** Whole-word significant terms in `text`, lowercased — the same overlap
 *  vocabulary used to score both sides of a JD/project comparison, so a
 *  collision like "rag" inside "leveraging" can't happen (word-bounded,
 *  not substring). */
function significantWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w)),
  );
}

function overlapScore(words: Set<string>, jdWords: Set<string>): number {
  let n = 0;
  for (const w of words) if (jdWords.has(w)) n++;
  return n;
}

/** Identity/access-control/compliance vocabulary — rare and highly diagnostic
 *  wherever it appears (very few JDs ask for SCIM or ReBAC), unlike commodity
 *  infra nouns (Terraform, Kubernetes, AWS) that show up in most backend/
 *  platform postings regardless of what's actually distinctive about the
 *  role. A project's `matchTerms` hit in this list counts for more than one
 *  that isn't, so a project whose real work is specifically about
 *  auth/permissions can outrank one that just shares a common tech stack. */
const HIGH_SIGNAL_TERMS = new Set([
  "rbac", "abac", "rebac", "scim", "saml", "sso", "oauth2", "oauth", "ldap",
  "openid", "mfa", "idp", "access control", "identity management",
  "identity synchronization", "membership management", "single sign-on",
]);

function termWeight(term: string): number {
  return HIGH_SIGNAL_TERMS.has(term.toLowerCase()) ? 3 : 1;
}

/** Whole-phrase, case-insensitive match — `phrase` can be one word or several. */
function hasPhrase(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`, "i").test(text);
}

export function buildResumeModel(
  master: MasterResume,
  archetype: ArchetypeKey,
  jd?: JdTailor,
): ResumeModel {
  const a = master.archetypes[archetype];
  const jdSkills = new Set((jd?.skillNames ?? []).map((s) => s.toLowerCase()));
  const jdProjects = new Set((jd?.projectNames ?? []).map((s) => s.toLowerCase()));
  const jdWords = jd?.jdText ? significantWords(jd.jdText) : new Set<string>();

  // skills — group order from the archetype, JD matches hoisted within each group
  const byLabel = new Map(master.skills.map((g) => [g.label, g]));
  const skills = a.skillOrder
    .map((label) => byLabel.get(label))
    .filter((g): g is (typeof master.skills)[number] => !!g)
    .map((g) => ({ label: g.label, items: hoist(g.items, jdSkills) }));

  // experience — bullets whose actual content overlaps the JD's own words
  // lead (word-bounded, not the raw substring check this used to be — that
  // let a short jdSkill collide inside an unrelated word), tech hoisted
  const experience = master.experience.map((e) => ({
    ...e,
    tech: hoist(e.tech, jdSkills),
    bullets: jdWords.size
      ? [...e.bullets].sort(
          (x, y) =>
            overlapScore(significantWords(y), jdWords) -
            overlapScore(significantWords(x), jdWords),
        )
      : e.bullets,
  }));

  // projects — scored by each project's own curated `matchTerms` found in the
  // JD's real text, not just the knowledge-graph's synced-feature index
  // (`jdProjects`, from get_proof_for_jd): that index only "sees" projects
  // with a portfolio card, so a project with no card (e.g. a client project
  // written up as a Notion case study instead) could never be recognized as
  // the JD's best match no matter how well its real work fit. A graph match
  // is still a trustworthy signal (backed by a verified shipped feature), so
  // it's kept as a modest boost — but it no longer dominates outright, so a
  // project with no card can still out-rank one that merely shares a common
  // tech stack with the JD.
  const jdTextLower = (jd?.jdText ?? "").toLowerCase();
  const bySlug = new Map(master.projects.map((p) => [p.slug, p]));
  const ordered = a.projectOrder
    .map((slug) => bySlug.get(slug))
    .filter((p): p is (typeof master.projects)[number] => !!p);
  const projectScore = (p: (typeof ordered)[number]) => {
    const graphBoost = has(jdProjects, p.name) ? 1 : 0;
    const termScore = (p.matchTerms ?? [])
      .filter((t) => hasPhrase(jdTextLower, t))
      .reduce((sum, t) => sum + termWeight(t), 0);
    return graphBoost + termScore;
  };
  const scored = ordered
    .map((p) => ({ p, score: projectScore(p) }))
    .sort((x, y) => y.score - x.score); // stable — ties keep the archetype's default order
  // show up to 4 projects by default (the whole catalog today — Japshop is
  // kept compact so its financial-ledger angle isn't lost); a JD that
  // strongly matches most of the catalog gets a 5th slot if one ever exists.
  const matchedCount = scored.filter((s) => s.score > 0).length;
  const count = matchedCount >= 4 ? 5 : 4;
  const portfolioBase = master.portfolioUrl.replace(/\/$/, "");
  const projects = scored.slice(0, count).map(({ p }) => {
    const rawBullets = p.bulletsByArchetype?.[archetype] ?? p.bullets;
    const bullets = jdWords.size
      ? [...rawBullets].sort(
          (x, y) =>
            overlapScore(significantWords(y.text), jdWords) -
            overlapScore(significantWords(x.text), jdWords),
        )
      : rawBullets;
    return {
      name: p.name,
      nestUnder: p.nestUnder ?? null,
      oneLiner: p.oneLiner,
      bullets: bullets.map((b) => ({
        text: b.text,
        link: b.link
          ? {
              label: "proof",
              // an absolute URL (e.g. an external doc) is used as-is; a bare
              // "<slug>#<feature>" is a portfolio card, resolved against the base.
              url: /^https?:\/\//.test(b.link) ? b.link : `${portfolioBase}/projects/${b.link}`,
            }
          : null,
      })),
      tech: hoist(p.tech, jdSkills),
      repoUrl: p.repoUrl,
      repoUrl2: p.repoUrl2,
      docUrl: p.docUrl,
      docLabel: p.docLabel,
      liveUrl: p.liveUrl,
    };
  });

  const contactLine: ContactSegment[] = [
    { text: master.location },
    { text: master.email },
    { text: master.phone },
    { text: master.portfolioUrl.replace(/^https?:\/\//, ""), url: master.portfolioUrl },
    { text: master.linkedin.replace(/^https?:\/\//, ""), url: master.linkedin },
    { text: master.github.replace(/^https?:\/\//, ""), url: master.github },
  ];

  return {
    name: master.name,
    title: master.title[a.summaryKey] ?? master.title.default,
    contactLine,
    summary: master.summary[a.summaryKey] ?? master.summary.default,
    skills,
    experience,
    projects,
    education: master.education,
    archetypeLabel: a.label,
    tailoredTo: jd ? "this job description" : null,
  };
}

// ── Markdown (ATS-clean: single column, standard headings, no tables) ──────

const nestedLabel = () =>
  `Independent projects, built alongside this role — not company deliverables or company-owned work.`;

/** Projects built alongside an employer render inside that Experience entry;
 *  everything else (or a `nestUnder` naming a company that isn't on the page)
 *  stays a standalone project. */
function splitProjects(m: ResumeModel) {
  const companies = new Set(m.experience.map((e) => e.company));
  return {
    nestedIn: (company: string) => m.projects.filter((p) => p.nestUnder === company),
    standalone: m.projects.filter((p) => !p.nestUnder || !companies.has(p.nestUnder)),
  };
}

function pushProjectMd(L: string[], p: ResumeModel["projects"][number], heading: string) {
  L.push(``);
  L.push(`${heading} ${p.name}`);
  L.push(p.oneLiner);
  for (const b of p.bullets)
    L.push(`- ${b.text}${b.link ? ` [(${b.link.label})](${b.link.url})` : ""}`);
  const links = repoLinks(p);
  const linksMd = links.map((l) => `[${l.label}](${l.url})`).join("  ·  ");
  L.push(`*Tech: ${p.tech.join(", ")}*${linksMd ? `  ·  ${linksMd}` : ""}`);
}

export function toMarkdown(m: ResumeModel): string {
  const L: string[] = [];
  const { nestedIn, standalone } = splitProjects(m);
  L.push(`# ${m.name}`);
  L.push(`${m.title}`);
  L.push(``);
  L.push(
    m.contactLine
      .map((s) => (s.url ? `[${s.text}](${s.url})` : s.text))
      .join("  |  "),
  );
  L.push(``);
  L.push(`## Summary`);
  L.push(m.summary);
  L.push(``);
  L.push(`## Skills`);
  for (const g of m.skills) L.push(`**${g.label}:** ${g.items.join(", ")}`);
  L.push(``);
  L.push(`## Experience`);
  for (const e of m.experience) {
    L.push(``);
    L.push(`### ${e.role} — ${e.company}`);
    L.push(`${e.location} | ${e.period}`);
    for (const b of e.bullets) L.push(`- ${b}`);
    if (e.tech.length && !e.hideTech) L.push(`*Tech: ${e.tech.join(", ")}*`);
    const nested = nestedIn(e.company);
    if (nested.length) {
      const label = e.projectsLabel ?? nestedLabel();
      if (label) {
        L.push(``);
        L.push(`**${label}**`);
      }
      for (const p of nested) pushProjectMd(L, p, "####");
    }
  }
  if (standalone.length) {
    L.push(``);
    L.push(`## Projects`);
    for (const p of standalone) pushProjectMd(L, p, "###");
  }
  L.push(``);
  L.push(`## Education`);
  for (const ed of m.education) {
    L.push(`**${ed.degree}**, ${ed.institution} — ${ed.period}`);
    if (ed.note) L.push(`*${ed.note}*`);
  }
  L.push(``);
  return L.join("\n");
}

// ── HTML (ATS-clean; open + Print-to-PDF for a text-based PDF, no deps) ───

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Typography on a continuous scale, t = 0 (tightest) … 1 (most spacious).
 * A JD-tailored résumé can pull in more projects/bullets than the untailored
 * default, so no single fixed size fits both: too big and it spills to a
 * 3rd page, too small and page 2 is left half empty. `renderResumePdf` binary-
 * searches t for the largest value that still fits the page budget, so every
 * résumé ends up as roomy as its content allows instead of snapping between a
 * few presets and stranding a blank band at the bottom.
 */
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const pt = (n: number) => `${+n.toFixed(2)}pt`;

function typography(t: number) {
  const f = lerp(10, 11.6, t);
  return {
    f,
    fontSize: pt(f),
    lineHeight: (+lerp(1.18, 1.46, t).toFixed(3)).toString(),
    p: pt(lerp(1, 3, t)),
    ul: `${pt(lerp(1, 3, t))} 0 ${pt(lerp(2.5, 4.5, t))} 16pt`,
    li: pt(lerp(0.3, 2.6, t)),
    h2: `${pt(lerp(7, 13, t))} 0 ${pt(lerp(2, 5, t))}`,
    h3: `${pt(lerp(5, 8, t))} 0 ${pt(lerp(1, 2.5, t))}`,
  };
}

export function toHtml(m: ResumeModel, t = 0.6): string {
  const parts: string[] = [];
  parts.push(`<h1>${esc(m.name)}</h1>`);
  parts.push(`<p class="title">${esc(m.title)}</p>`);
  parts.push(
    `<p class="contact">${m.contactLine
      .map((s) => (s.url ? `<a href="${esc(s.url)}">${esc(s.text)}</a>` : esc(s.text)))
      .join("  |  ")}</p>`,
  );
  parts.push(`<h2>Summary</h2><p>${esc(m.summary)}</p>`);
  parts.push(`<h2>Skills</h2>`);
  for (const g of m.skills)
    parts.push(`<p><strong>${esc(g.label)}:</strong> ${esc(g.items.join(", "))}</p>`);
  const { nestedIn, standalone } = splitProjects(m);
  const projectHtml = (pr: ResumeModel["projects"][number], tag: "h3" | "h4") => {
    parts.push(`<${tag}>${esc(pr.name)}</${tag}>`);
    parts.push(`<p>${esc(pr.oneLiner)}</p>`);
    parts.push(
      `<ul>${pr.bullets
        .map(
          (b) =>
            `<li>${esc(b.text)}${b.link ? `&nbsp;<a href="${esc(b.link.url)}">(${esc(b.link.label)})</a>` : ""}</li>`,
        )
        .join("")}</ul>`,
    );
    const links = repoLinks(pr);
    const linksHtml = links
      .map((l) => `<a href="${esc(l.url)}">${esc(l.label).replace(/ /g, "&nbsp;")}</a>`)
      .join("  ·  ");
    parts.push(
      `<p class="tech">Tech: ${esc(pr.tech.join(", "))}${linksHtml ? `  ·  ${linksHtml}` : ""}</p>`,
    );
  };
  parts.push(`<h2>Experience</h2>`);
  for (const e of m.experience) {
    parts.push(`<h3>${esc(e.role)} — ${esc(e.company)}</h3>`);
    parts.push(`<p class="meta">${esc(e.location)} | ${esc(e.period)}</p>`);
    if (e.bullets.length)
      parts.push(`<ul>${e.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`);
    if (e.tech.length && !e.hideTech) parts.push(`<p class="tech">Tech: ${esc(e.tech.join(", "))}</p>`);
    const nested = nestedIn(e.company);
    if (nested.length) {
      const label = e.projectsLabel ?? nestedLabel();
      if (label) parts.push(`<p class="subhead">${esc(label)}</p>`);
      for (const pr of nested) {
        parts.push(`<div class="nested">`);
        projectHtml(pr, "h4");
        parts.push(`</div>`);
      }
    }
  }
  if (standalone.length) {
    parts.push(`<h2>Projects</h2>`);
    for (const pr of standalone) projectHtml(pr, "h3");
  }
  parts.push(`<h2>Education</h2>`);
  for (const ed of m.education)
    parts.push(`<p><strong>${esc(ed.degree)}</strong>, ${esc(ed.institution)} — ${esc(ed.period)}</p>`);

  const d = typography(Math.min(1, Math.max(0, t)));
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(m.name)} — Résumé</title>
<style>
  @page{size:letter;margin:0.45in}
  body{font-family:Calibri,Arial,Helvetica,sans-serif;font-size:${d.fontSize};line-height:${d.lineHeight};color:#111;max-width:7.6in;margin:0.45in auto;padding:0 0.15in}
  h1{font-size:18pt;margin:0 0 1pt}
  h2{font-size:${pt(d.f + 1)};margin:${d.h2};border-bottom:1px solid #ccc;padding-bottom:1pt}
  h3{font-size:${pt(d.f + 0.1)};margin:${d.h3}}
  h4{font-size:${pt(d.f - 0.2)};margin:${d.h3}}
  .nested{margin-left:14pt}
  .subhead{font-weight:600;font-size:${pt(d.f - 0.7)};margin:5pt 0 0;color:#333}
  p{margin:${d.p} 0}
  ul{margin:${d.ul};padding:0}
  li{margin:${d.li} 0;orphans:1;widows:1}
  h2,h3,h4,.subhead{break-after:avoid}
  h3+p,h4+p{break-inside:avoid;break-after:avoid}
  .tech{break-before:avoid}
  .title{font-weight:600}
  .contact,.meta,.tech{color:#555;font-size:${pt(d.f - 1.2)}}
  a{color:#1a5fb4;text-decoration:none}
  @media print{body{margin:0;max-width:none;padding:0}a{color:#1a5fb4}}
</style></head><body>${parts.join("\n")}</body></html>`;
}

// ── PDF via headless Chrome (ATS-safe: it's just the printed HTML) ────────

/**
 * Render `htmlPath` to `pdfPath` using an already-installed Chrome/Chromium/Edge.
 * Returns false (no throw) when no browser is found — callers keep the HTML as
 * the fallback and print it by hand.
 */
export function htmlToPdf(htmlPath: string, pdfPath: string): boolean {
  const chrome = findChrome();
  if (!chrome) return false;
  execSync(
    `"${chrome}" --headless --disable-gpu --no-pdf-header-footer ` +
      `--print-to-pdf="${pdfPath}" "file://${htmlPath}"`,
    { stdio: "ignore", timeout: 60_000 },
  );
  return true;
}

/** Best-effort PDF page count off the Pages tree's `/Count` entry — good
 *  enough for Chrome's print-to-pdf output (the only kind this module ever
 *  produces), which writes that header uncompressed. Returns null if it
 *  can't be found, which callers treat as "unknown, stop retrying". */
function countPdfPages(pdfPath: string): number | null {
  try {
    const text = readFileSync(pdfPath, "latin1");
    const m = text.match(/\/Count\s+(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  } catch {
    return null;
  }
}

export interface RenderResumePdfResult {
  html: string;
  pdfOk: boolean;
  pages: number | null;
  /** the typography scale used, 0 (tightest) … 1 (most spacious) */
  density: number;
}

/**
 * Writes resume.html + prints resume.pdf at the largest typography scale that
 * still fits within `maxPages` (binary search over `typography(t)`), so the
 * page budget is used fully instead of leaving a blank band at the bottom.
 * If even the tightest scale overflows, that tightest render is kept — never
 * worse than not searching.
 */
export function renderResumePdf(
  m: ResumeModel,
  htmlPath: string,
  pdfPath: string,
  maxPages = 2,
): RenderResumePdfResult {
  const render = (t: number) => {
    const html = toHtml(m, t);
    writeFileSync(htmlPath, html);
    const pdfOk = htmlToPdf(htmlPath, pdfPath);
    const pages = pdfOk ? countPdfPages(pdfPath) : null;
    return { html, pdfOk, pages, density: +t.toFixed(3) };
  };
  const fits = (r: { pages: number | null }) => r.pages == null || r.pages <= maxPages;

  let best = render(1);
  if (!best.pdfOk || fits(best)) return best; // no Chrome, or already roomy enough

  let lo = 0;
  let hi = 1;
  let found: number | null = null;
  for (let i = 0; i < 7; i++) {
    const mid = (lo + hi) / 2;
    if (fits(render(mid))) {
      found = mid;
      lo = mid;
    } else hi = mid;
  }
  best = render(found ?? 0); // last render may have been an overflowing probe
  return best;
}

// ── DOCX (single column, Calibri 11, Heading styles, no tables/images) ────

const p = (text: string, opts?: { bold?: boolean; italics?: boolean }) =>
  new Paragraph({
    children: [new TextRun({ text, bold: opts?.bold, italics: opts?.italics })],
    spacing: { after: 80 },
  });

const bullet = (text: string) =>
  new Paragraph({
    text,
    bullet: { level: 0 },
    spacing: { after: 40 },
  });

const hyperlink = (label: string, url: string, opts?: { italics?: boolean }) =>
  new ExternalHyperlink({
    link: url,
    children: [new TextRun({ text: label, style: "Hyperlink", italics: opts?.italics })],
  });

/** A trailing " · label · label" run of real hyperlinks, e.g. the Tech line's
 *  repo link(s) — same short-label-not-URL treatment as everywhere else. */
const linkRun = (links: Link[], opts?: { italics?: boolean }) =>
  links.flatMap((l) => [
    new TextRun({ text: "  ·  ", italics: opts?.italics }),
    hyperlink(l.label, l.url, opts),
  ]);

/** A bullet whose sentence ends with an optional " (proof)" hyperlink —
 *  parens are part of the clickable text, matching the Markdown/HTML render. */
const bulletWithLink = (text: string, link: Link | null) =>
  new Paragraph({
    bullet: { level: 0 },
    spacing: { after: 40 },
    children: [
      new TextRun({ text }),
      ...(link ? [new TextRun({ text: " " }), hyperlink(`(${link.label})`, link.url)] : []),
    ],
  });

/** The header contact line, " | "-separated — plain runs for text-only
 *  segments (location/email/phone), a real ExternalHyperlink for github/
 *  linkedin so they're clickable in the docx, matching the html/pdf render. */
const contactParagraph = (segments: ContactSegment[]) =>
  new Paragraph({
    spacing: { after: 80 },
    children: segments.flatMap((s, i) => [
      ...(i > 0 ? [new TextRun({ text: "  |  " })] : []),
      s.url ? hyperlink(s.text, s.url) : new TextRun({ text: s.text }),
    ]),
  });

export async function toDocxBuffer(m: ResumeModel): Promise<Buffer> {
  const children: Paragraph[] = [];

  children.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      alignment: AlignmentType.LEFT,
      children: [new TextRun({ text: m.name })],
    }),
  );
  children.push(p(m.title));
  children.push(contactParagraph(m.contactLine));

  children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, text: "Summary" }));
  children.push(p(m.summary));

  children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, text: "Skills" }));
  for (const g of m.skills) {
    children.push(
      new Paragraph({
        spacing: { after: 40 },
        children: [
          new TextRun({ text: `${g.label}: `, bold: true }),
          new TextRun({ text: g.items.join(", ") }),
        ],
      }),
    );
  }

  const { nestedIn, standalone } = splitProjects(m);
  const pushProject = (
    pr: ResumeModel["projects"][number],
    level: typeof HeadingLevel.HEADING_3 | typeof HeadingLevel.HEADING_4,
  ) => {
    children.push(new Paragraph({ heading: level, text: pr.name }));
    children.push(p(pr.oneLiner));
    for (const b of pr.bullets) children.push(bulletWithLink(b.text, b.link));
    children.push(
      new Paragraph({
        spacing: { after: 80 },
        children: [
          new TextRun({ text: `Tech: ${pr.tech.join(", ")}`, italics: true }),
          ...linkRun(repoLinks(pr), { italics: true }),
        ],
      }),
    );
  };

  children.push(
    new Paragraph({ heading: HeadingLevel.HEADING_2, text: "Experience" }),
  );
  for (const e of m.experience) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_3,
        text: `${e.role} — ${e.company}`,
      }),
    );
    children.push(p(`${e.location} | ${e.period}`, { italics: true }));
    for (const b of e.bullets) children.push(bullet(b));
    if (e.tech.length && !e.hideTech) children.push(p(`Tech: ${e.tech.join(", ")}`, { italics: true }));
    const nested = nestedIn(e.company);
    if (nested.length) {
      const label = e.projectsLabel ?? nestedLabel();
      if (label) children.push(p(label, { bold: true }));
      for (const pr of nested) pushProject(pr, HeadingLevel.HEADING_4);
    }
  }
  if (standalone.length) {
    children.push(
      new Paragraph({ heading: HeadingLevel.HEADING_2, text: "Projects" }),
    );
    for (const pr of standalone) pushProject(pr, HeadingLevel.HEADING_3);
  }

  children.push(
    new Paragraph({ heading: HeadingLevel.HEADING_2, text: "Education" }),
  );
  for (const ed of m.education) {
    children.push(p(`${ed.degree}, ${ed.institution} — ${ed.period}`));
  }

  const doc = new Document({
    styles: {
      default: {
        document: { run: { font: "Calibri", size: 22 } },
      },
    },
    sections: [{ properties: {}, children }],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}
