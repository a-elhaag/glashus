import type { Metadata } from "next"
import Link from "next/link"
import {
  Button,
  Chip,
  FileTile,
  Icon,
  BrandMark,
} from "@workspace/ui/components/glashus"
import { resolveBoardHref } from "@workspace/ui/lib/routes"

export const metadata: Metadata = {
  title: "Glashus — Exposure-Aware Cloud Drive",
  description: "A cloud drive that shows who can see your files",
}

const FEATURE_GROUPS = [
  {
    heading: "Your files",
    items: [
      { title: "Drive and folders", desc: "Drag to upload, move and trash" },
      {
        title: "File viewer",
        desc: "PDF with search, Office files, images, video",
      },
      { title: "Search", desc: "Find files by name or type" },
      { title: "Version history", desc: "Restore an earlier version" },
      { title: "Trash", desc: "Deletes itself after 30 days" },
      { title: "Export everything", desc: "Download your data as a ZIP" },
    ],
  },
  {
    heading: "Sharing",
    items: [
      { title: "Expiring links", desc: "End date, PIN and download limit" },
      {
        title: "Share dashboard",
        desc: "Every link in one table, with revoke",
      },
      {
        title: "Redacted copy",
        desc: "Text files with sensitive values hidden",
      },
      { title: "Shared with me", desc: "Files other people send you" },
      { title: "Exposure score and map", desc: "See what is open right now" },
    ],
  },
  {
    heading: "Security",
    items: [
      { title: "Virus scan", desc: "Every upload is quarantined and checked" },
      {
        title: "Sensitive data check",
        desc: "IDs, bank numbers and keys in text files",
      },
      { title: "Encrypted storage", desc: "A separate data key for each user" },
      { title: "Canary files", desc: "Bait that tells you when it is opened" },
      { title: "Live alerts", desc: "Viruses, canaries and mass changes" },
      { title: "Activity log", desc: "Who did what, and when" },
    ],
  },
] as const

const TEAM = [
  { name: "Anas Ahmed", id: "192200122" },
  { name: "Sohaila Tamer", id: "192200251" },
  { name: "Youstina Adel", id: "192200148" },
  { name: "Farida Hassan", id: "192200221" },
  { name: "Ruba Tarek", id: "192200243" },
] as const

const FAQS = [
  {
    q: "What happens when a link expires?",
    a: "The link stops working. The file itself is untouched.",
  },
  {
    q: "Which files are checked for sensitive data?",
    a: "Text files up to 10 MB, such as TXT, CSV, JSON and ENV. Every file is checked for viruses, but PDF, Office files and images are not read for sensitive data.",
  },
  {
    q: "Is this a real product?",
    a: "It is a university Cloud Computing project, running on Google Cloud.",
  },
] as const

export default function LandingPage() {
  return (
    <div className="plain" style={{ minHeight: "100vh", color: "var(--ink)" }}>
      <header
        className="lwrap row wrap between"
        style={{ paddingTop: 22, paddingBottom: 22 }}
      >
        <Link
          href={resolveBoardHref("Landing.dc.html")}
          className="row"
          style={{ gap: 10 }}
        >
          <BrandMark />
          <span
            style={{ fontSize: 17, fontWeight: 600, letterSpacing: "-0.02em" }}
          >
            Glashus
          </span>
        </Link>
        <nav className="row wrap" style={{ gap: 4 }} aria-label="Site">
          <Link
            href={resolveBoardHref("Landing.dc.html#features")}
            className="btn btn-md btn-ghost"
          >
            Features
          </Link>
          <Link
            href={resolveBoardHref("Landing.dc.html#faq")}
            className="btn btn-md btn-ghost"
          >
            FAQ
          </Link>
          <Link href="#team" className="btn btn-md btn-ghost">
            Team
          </Link>
          <Button
            label="Sign in"
            variant="ghost"
            size="md"
            href="Auth.dc.html"
          />
          <Button
            label="Get started"
            variant="dark"
            size="md"
            href="/auth?signup"
          />
        </nav>
      </header>

      <section className="lwrap" style={{ paddingTop: 56, paddingBottom: 96 }}>
        <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-2">
          <div className="col rise" style={{ gap: 24 }}>
            <h1
              style={{
                margin: 0,
                textWrap: "balance",
                fontSize: "clamp(36px, 4.4vw, 56px)",
                lineHeight: 1.08,
                fontWeight: 500,
                letterSpacing: "-0.03em",
              }}
            >
              Your drive shows your files. Glashus shows who can see them
            </h1>
            <p className="lead">
              Every upload is checked for viruses and every link has an end
              date. One screen shows what is exposed, and one click fixes it.
            </p>
            <div className="row wrap" style={{ gap: 12 }}>
              <Button
                label="Create your drive"
                variant="primary"
                size="lg"
                href="/auth?signup"
              />
              <Button
                label="See the features"
                variant="secondary"
                size="lg"
                href="#features"
              />
            </div>
            <span className="xs muted">10 GB free</span>
          </div>

          <div>
            <div
              className="rise glass"
              style={{
                borderRadius: 16,
                overflow: "hidden",
                animationDelay: "120ms",
              }}
            >
              <div className="grid grid-cols-1 divide-y divide-black/10">
                <div className="col" style={{ padding: 20, gap: 12 }}>
                  <span className="xs m muted">Exposure score</span>
                  <div
                    className="row"
                    style={{ alignItems: "baseline", gap: 4 }}
                  >
                    <span
                      style={{
                        fontSize: 52,
                        fontWeight: 600,
                        letterSpacing: "-0.05em",
                        lineHeight: 1,
                      }}
                    >
                      62
                    </span>
                    <span className="sm muted">/ 100</span>
                  </div>
                  <div className="bar" style={{ display: "flex" }}>
                    <i style={{ width: "62%" }} />
                    <i style={{ width: "38%", background: "var(--accent)" }} />
                  </div>
                  <span className="xs muted" style={{ lineHeight: 1.5 }}>
                    3 things need your attention
                  </span>
                </div>

                <div>
                  <div className="row between" style={{ padding: "12px 14px" }}>
                    <span className="xs m muted">Recent files</span>
                    <span className="xs muted">Visibility</span>
                  </div>
                  <div
                    className="row"
                    style={{
                      padding: "10px 14px",
                      gap: 12,
                      borderTop: "1px solid rgba(17,17,17,0.05)",
                    }}
                  >
                    <FileTile ext="CSV" tone={2} size={32} />
                    <span className="sm m ell grow">payroll-2026.csv</span>
                    <span className="xs" style={{ color: "var(--accent)" }}>
                      ID, IBAN
                    </span>
                    <Chip label="Public" tone="accent" />
                  </div>
                  <div
                    className="row"
                    style={{
                      padding: "10px 14px",
                      gap: 12,
                      borderTop: "1px solid rgba(17,17,17,0.05)",
                    }}
                  >
                    <FileTile ext="ENV" tone={2} size={32} />
                    <span className="sm m ell grow">api-config.env</span>
                    <span className="xs" style={{ color: "var(--accent)" }}>
                      API key
                    </span>
                    <Chip label="Shared" tone="neutral" />
                  </div>
                  <div
                    className="row"
                    style={{
                      padding: "10px 14px",
                      gap: 12,
                      borderTop: "1px solid rgba(17,17,17,0.05)",
                    }}
                  >
                    <FileTile ext="PDF" tone={1} size={32} />
                    <span className="sm m ell grow">q3-pitch-deck.pdf</span>
                    <Chip label="Link · 2 days" tone="neutral" />
                  </div>
                  <div
                    className="row"
                    style={{
                      padding: "10px 14px",
                      gap: 12,
                      borderTop: "1px solid rgba(17,17,17,0.05)",
                    }}
                  >
                    <FileTile ext="DOC" tone={0} size={32} />
                    <span className="sm m ell grow">thesis-draft-v4.docx</span>
                    <Chip label="Private" tone="clear" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="how" className="lwrap lsec">
        <div className="col" style={{ gap: 14 }}>
          <h2 className="lh2">Two checks other drives skip</h2>
        </div>

        <div
          className="row wrap"
          style={{ gap: 64, alignItems: "center", padding: "44px 0" }}
        >
          <div
            className="col"
            style={{ gap: 16, flex: "1 1 380px", minWidth: 0, order: 1 }}
          >
            <h2 className="lh2" style={{ fontSize: 34 }}>
              It reads the file before the link exists
            </h2>
            <p className="lead" style={{ fontSize: 16 }}>
              Text files are read for IDs, bank numbers and API keys. You can
              share a copy with them hidden, with an end date on the link.
            </p>
            <ul
              style={{
                margin: "4px 0 0",
                padding: 0,
                listStyle: "none",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <li
                className="row sm"
                style={{ gap: 10, alignItems: "flex-start" }}
              >
                <span style={{ color: "var(--accent)", marginTop: 2 }}>
                  <Icon glyph="check" size={16} />
                </span>
                <span>Google Sensitive Data Protection finds the values</span>
              </li>
              <li
                className="row sm"
                style={{ gap: 10, alignItems: "flex-start" }}
              >
                <span style={{ color: "var(--accent)", marginTop: 2 }}>
                  <Icon glyph="check" size={16} />
                </span>
                <span>Expiry, download cap and optional PIN on links</span>
              </li>
              <li
                className="row sm"
                style={{ gap: 10, alignItems: "flex-start" }}
              >
                <span style={{ color: "var(--accent)", marginTop: 2 }}>
                  <Icon glyph="check" size={16} />
                </span>
                <span>A redacted copy leaves your original unchanged</span>
              </li>
            </ul>
          </div>

          <div style={{ flex: "1 1 420px", minWidth: 0, order: 2 }}>
            <div
              className="col glass"
              style={{ borderRadius: 22, padding: 22, gap: 14 }}
            >
              <div className="row" style={{ gap: 12 }}>
                <FileTile ext="CSV" tone={2} size={40} />
                <div className="col" style={{ gap: 1 }}>
                  <span className="m">Share payroll-2026.csv</span>
                  <span className="xs muted">
                    Checked before the link exists
                  </span>
                </div>
              </div>
              <div
                className="col glass-soft"
                style={{ borderRadius: 14, padding: 14, gap: 10 }}
              >
                <span className="sm b">2 sensitive items found</span>
                <div className="row between sm">
                  <span className="muted">National ID</span>
                  <span className="mono">•••• ••• 4821</span>
                </div>
                <div className="row between sm">
                  <span className="muted">IBAN</span>
                  <span className="mono">DE89 •••• •••• 3000 00</span>
                </div>
              </div>
              <div className="row between wrap" style={{ gap: 8 }}>
                <span className="xs muted">
                  Ends in 7 days · 5 downloads · PIN
                </span>
                <Button
                  label="Share redacted copy"
                  variant="primary"
                  size="sm"
                  href="Share.dc.html"
                />
              </div>
            </div>
          </div>
        </div>

        <div
          className="row wrap"
          style={{ gap: 64, alignItems: "center", padding: "44px 0" }}
        >
          <div
            className="col"
            style={{ gap: 16, flex: "1 1 380px", minWidth: 0, order: 2 }}
          >
            <h2 className="lh2" style={{ fontSize: 34 }}>
              One map of every route out
            </h2>
            <p className="lead" style={{ fontSize: 16 }}>
              Links and people drawn on a single graph. The exposed routes are
              the only colored lines.
            </p>
            <ul
              style={{
                margin: "4px 0 0",
                padding: 0,
                listStyle: "none",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <li
                className="row sm"
                style={{ gap: 10, alignItems: "flex-start" }}
              >
                <span style={{ color: "var(--accent)", marginTop: 2 }}>
                  <Icon glyph="check" size={16} />
                </span>
                <span>Exposure score that moves when you fix things</span>
              </li>
              <li
                className="row sm"
                style={{ gap: 10, alignItems: "flex-start" }}
              >
                <span style={{ color: "var(--accent)", marginTop: 2 }}>
                  <Icon glyph="check" size={16} />
                </span>
                <span>Canary files that alert you when opened</span>
              </li>
              <li
                className="row sm"
                style={{ gap: 10, alignItems: "flex-start" }}
              >
                <span style={{ color: "var(--accent)", marginTop: 2 }}>
                  <Icon glyph="check" size={16} />
                </span>
                <span>Alerts when many files change at once</span>
              </li>
            </ul>
          </div>

          <div style={{ flex: "1 1 420px", minWidth: 0, order: 1 }}>
            <div className="glass" style={{ borderRadius: 22, padding: 18 }}>
              <svg
                viewBox="0 0 420 240"
                width="100%"
                height="240"
                role="img"
                aria-label="Exposure map sample"
                style={{ color: "var(--accent)" }}
              >
                <line
                  x1="210"
                  y1="120"
                  x2="90"
                  y2="50"
                  stroke="currentColor"
                  strokeWidth="2"
                />
                <line
                  x1="90"
                  y1="50"
                  x2="330"
                  y2="40"
                  stroke="currentColor"
                  strokeWidth="2"
                />
                <line
                  x1="210"
                  y1="120"
                  x2="80"
                  y2="190"
                  stroke="rgba(17,17,17,0.25)"
                  strokeWidth="1.5"
                  strokeDasharray="4 5"
                />
                <circle
                  cx="210"
                  cy="120"
                  r="22"
                  fill="#fff"
                  stroke="rgba(17,17,17,0.2)"
                />
                <circle
                  cx="90"
                  cy="50"
                  r="16"
                  fill="#fff"
                  stroke="currentColor"
                  strokeWidth="2"
                />
                <circle
                  cx="330"
                  cy="40"
                  r="16"
                  fill="#fff"
                  stroke="currentColor"
                  strokeWidth="2"
                />
                <circle
                  cx="80"
                  cy="190"
                  r="14"
                  fill="#fff"
                  stroke="rgba(17,17,17,0.2)"
                />
                <text
                  x="210"
                  y="124"
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight="600"
                  fill="#111"
                >
                  You
                </text>
                <text
                  x="90"
                  y="82"
                  textAnchor="middle"
                  fontSize="11"
                  fill="#2E2E2E"
                >
                  payroll.csv
                </text>
                <text
                  x="330"
                  y="72"
                  textAnchor="middle"
                  fontSize="11"
                  fill="#2E2E2E"
                >
                  Public web
                </text>
                <text
                  x="80"
                  y="220"
                  textAnchor="middle"
                  fontSize="11"
                  fill="#2E2E2E"
                >
                  4 people
                </text>
              </svg>
            </div>
          </div>
        </div>
      </section>

      <section id="features" className="lwrap lsec">
        <div className="col" style={{ gap: 14, marginBottom: 36 }}>
          <h2 className="lh2">Everything in the drive</h2>
        </div>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
            gap: 32,
          }}
        >
          {FEATURE_GROUPS.map((group) => (
            <div key={group.heading} className="col" style={{ gap: 8 }}>
              <h3 className="h3">{group.heading}</h3>
              <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                {group.items.map((item) => (
                  <li
                    key={item.title}
                    className="row"
                    style={{
                      gap: 12,
                      alignItems: "flex-start",
                      padding: "10px 0",
                      borderTop: "1px solid rgba(17,17,17,0.07)",
                    }}
                  >
                    <div className="col" style={{ gap: 1 }}>
                      <span className="sm m">{item.title}</span>
                      <span className="xs muted">{item.desc}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section id="faq" className="lwrap lsec">
        <div className="row wrap" style={{ gap: 64, alignItems: "flex-start" }}>
          <div className="col" style={{ gap: 14, flex: "0 1 320px" }}>
            <h2 className="lh2" style={{ fontSize: 34 }}>
              Fair questions
            </h2>
          </div>
          <div style={{ flex: "1 1 520px", minWidth: 0 }}>
            {FAQS.map((item) => (
              <details key={item.q} className="faq">
                <summary>{item.q}</summary>
                <p>{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section id="team" className="lwrap lsec">
        <div className="col" style={{ gap: 8, marginBottom: 28 }}>
          <h2 className="lh2" style={{ fontSize: 34 }}>
            The team
          </h2>
          <p className="lead" style={{ fontSize: 16 }}>
            Cloud Computing (SET 472), Egyptian Chinese University
          </p>
        </div>
        <ul
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
            gap: 16,
            listStyle: "none",
            margin: 0,
            padding: 0,
          }}
        >
          {TEAM.map((member) => (
            <li key={member.id} className="col card glass" style={{ gap: 2 }}>
              <span className="sm m">{member.name}</span>
              <span className="xs muted mono">{member.id}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="lwrap" style={{ paddingBottom: 88 }}>
        <div
          className="row wrap between glass"
          style={{ borderRadius: 28, padding: "44px 48px", gap: 24 }}
        >
          <div className="col" style={{ gap: 8 }}>
            <h2 className="lh2" style={{ fontSize: 34 }}>
              See your own exposure score
            </h2>
            <p className="lead" style={{ fontSize: 16 }}>
              Upload one file. The first scan takes a few seconds.
            </p>
          </div>
          <Button
            label="Create your drive"
            variant="primary"
            size="lg"
            href="/auth?signup"
          />
        </div>
      </section>

      <footer
        className="lwrap"
        style={{
          paddingTop: 48,
          paddingBottom: 40,
          borderTop: "1px solid rgba(17,17,17,0.08)",
        }}
      >
        <div
          className="row wrap between"
          style={{ alignItems: "flex-start", gap: 40 }}
        >
          <div className="col" style={{ gap: 10, maxWidth: 320 }}>
            <Link
              href={resolveBoardHref("Landing.dc.html")}
              className="row"
              style={{ gap: 10 }}
            >
              <BrandMark />
              <span
                style={{
                  fontSize: 17,
                  fontWeight: 600,
                  letterSpacing: "-0.02em",
                }}
              >
                Glashus
              </span>
            </Link>
            <span className="sm muted">
              A cloud drive that shows who can see your files. Built as a Cloud
              Computing course project.
            </span>
          </div>
          <div
            className="row wrap"
            style={{ gap: 64, alignItems: "flex-start" }}
          >
            <div className="col" style={{ gap: 10 }}>
              <span className="xs b">Product</span>
              <Link
                href={resolveBoardHref("Landing.dc.html#features")}
                className="sm muted"
              >
                Features
              </Link>
              <Link
                href={resolveBoardHref("Auth.dc.html")}
                className="sm muted"
              >
                Sign in
              </Link>
            </div>
            <div className="col" style={{ gap: 10 }}>
              <span className="xs b">Legal</span>
              <Link
                href={resolveBoardHref("Terms.dc.html")}
                className="sm muted"
              >
                Terms
              </Link>
              <Link
                href={resolveBoardHref("Privacy.dc.html")}
                className="sm muted"
              >
                Privacy
              </Link>
            </div>
            <div className="col" style={{ gap: 10 }}>
              <span className="xs b">Project</span>
              <Link
                href={resolveBoardHref("Shortcuts.dc.html")}
                className="sm muted"
              >
                Shortcuts
              </Link>
            </div>
          </div>
        </div>
      </footer>
    </div>
  )
}
