"use client"

import * as React from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import {
  Button,
  Chip,
  Icon,
  PageHead,
} from "@workspace/ui/components/glashus"
import { AppSidebar } from "@/components/app-sidebar"
import { AiConsentPrompt, useAiConsentRequest } from "@/components/ai-consent-prompt"
import { AiSourceList, type AiCitation } from "@/components/ai-source-list"
import {
  useFolders,
  useInvalidateDrive,
  useMe,
} from "@/lib/queries"

interface AskTurn {
  id: string
  role: "user" | "assistant"
  text: string
  citations?: AiCitation[]
  maskedCount?: number
  ignoredCount?: number
  consentBlocked?: boolean
  consentMessage?: string | null
  coverage?: { eligibleFiles: number; searchedFiles: number }
}

const PROMPT_SUGGESTIONS = [
  "Summarize my uploaded documents without sensitive values",
  "Which files in my drive contain sensitive findings?",
  "What folders currently permit AI questions?",
]

function AskInner() {
  const params = useSearchParams()
  const initialQuery = params.get("q")?.trim() ?? ""

  const { data: folders = [] } = useFolders()
  const { data: me } = useMe()
  const invalidate = useInvalidateDrive()
  const { ask, pending, decide } = useAiConsentRequest()

  const [folderId, setFolderId] = React.useState<string>("")
  const [draft, setDraft] = React.useState(initialQuery)
  const [messages, setMessages] = React.useState<AskTurn[]>([])
  const [asking, setAsking] = React.useState(false)

  const submitQuestion = React.useCallback(
    async (rawQuestion: string, targetFolderId: string | null) => {
      const q = rawQuestion.trim()
      if (!q || asking) return
      setDraft("")
      setMessages((prev) => [
        ...prev,
        { id: `u-${Date.now()}`, role: "user", text: q },
      ])
      setAsking(true)
      try {
        const res = await ask(q, targetFolderId)
        if (!res) {
          setMessages((prev) => [...prev, { id: `c-${Date.now()}`, role: "assistant", text: "Request cancelled. No files were sent to AI." }])
          return
        }
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: "assistant",
            text: res.answer,
            citations: res.citations,
            maskedCount: res.maskedCount,
            ignoredCount: res.ignoredCount,
            consentBlocked: res.consentBlocked,
            consentMessage: res.consentMessage,
            coverage: res.coverage,
          },
        ])
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: "assistant",
            text: err instanceof Error ? err.message : "Could not ask files.",
          },
        ])
      } finally {
        invalidate()
        setAsking(false)
      }
    },
    [ask, asking, invalidate]
  )
  const aiMode = me?.user.aiMode ?? "off"

  return (
    <div className="app" style={{ minHeight: 900 }}>
      <AppSidebar active="ask" />
      <main className="main">
        <PageHead
          title="Ask my files"
          sub="Semantic search over consented, masked excerpts with linked source citations."
          cta="AI access log"
          ctaIcon="clock"
          ctaHref="/ai/log"
        />

        {me && aiMode === "off" ? (
          <div
            className="glass card row wrap between"
            style={{
              padding: "14px 18px",
              gap: 12,
              borderColor: "rgba(217,119,6,0.45)",
            }}
          >
            <div className="row" style={{ gap: 10 }}>
              <Icon glyph="warn" size={18} />
              <span className="sm m">
                Global AI access is paused in Settings. Questions will be blocked
                until resumed.
              </span>
            </div>
            <Button
              label="Open AI settings"
              size="sm"
              variant="primary"
              href="/drive/settings#ai-consent"
            />
          </div>
        ) : null}

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(230px, 280px) minmax(0, 1fr)",
            gap: 16,
            alignItems: "start",
          }}
        >
          <aside className="glass card col" style={{ gap: 10 }}>
            <span className="xs muted">FOLDER CONSENT SCOPE</span>
            <button
              type="button"
              aria-pressed={folderId === ""}
              onClick={() => setFolderId("")}
              className="row between"
              style={{
                padding: "10px 12px",
                borderRadius: 12,
                border: "none",
                cursor: "pointer",
                textAlign: "left",
                background:
                  folderId === "" ? "rgba(255,255,255,0.7)" : "transparent",
              }}
            >
              <span className="sm m">All consented folders</span>
              <Chip label={me ? aiMode : "Loading"} tone={aiMode === "off" ? "accent" : "clear"} />
            </button>

            {folders.map((fld) => {
              const selected = folderId === fld.id
              return (
                <button
                  key={fld.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setFolderId(fld.id)}
                  className="row between"
                  style={{
                    padding: "10px 12px",
                    borderRadius: 12,
                    border: "none",
                    cursor: "pointer",
                    textAlign: "left",
                    background: selected
                      ? "rgba(255,255,255,0.7)"
                      : "transparent",
                  }}
                >
                  <span className="row" style={{ gap: 8, minWidth: 0 }}>
                    <Icon glyph="folder" size={15} />
                    <span className="sm m ell">{fld.name}</span>
                  </span>
                  <Chip
                    label={fld.vault ? "Vault · Off" : fld.aiConsent}
                    tone={fld.vault || fld.aiConsent === "off" ? "neutral" : "clear"}
                  />
                </button>
              )
            })}

            <hr className="hr" />
            <Link
              href="/drive/settings#ai-consent"
              className="xs m"
              style={{ color: "var(--accent)" }}
            >
              Manage folder AI consent in Settings →
            </Link>
          </aside>

          <section className="glass card col" style={{ gap: 14, minHeight: 520 }}>
            <div className="col grow" style={{ gap: 12 }}>
              {messages.length === 0 ? (
                <div className="col" style={{ gap: 12, padding: "20px 6px" }}>
                  <span className="h2">Ask anything across consented folders</span>
                  <p className="p muted" style={{ margin: 0 }}>
                    PII tokens and secrets are masked before leaving Glashus, and
                    prompt-injection strings inside uploaded documents are
                    stripped.
                  </p>
                  <div className="row wrap" style={{ gap: 8, marginTop: 4 }}>
                    {PROMPT_SUGGESTIONS.map((s) => (
                      <Button
                        key={s}
                        label={s}
                        size="sm"
                        variant="secondary"
                        disabled={asking || !me || aiMode === "off"}
                        onClick={() =>
                          void submitQuestion(s, folderId || null)
                        }
                      />
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((m) => (
                  <div
                    key={m.id}
                    className={m.role === "user" ? "glass-soft col" : "col"}
                    style={{
                      padding: m.role === "user" ? "12px 14px" : "4px 2px",
                      borderRadius: 14,
                      gap: 8,
                    }}
                  >
                    <span className="xs muted">
                      {m.role === "user" ? "YOU" : "GLASHUS AI"}
                    </span>
                    <div className="sm" style={{ lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
                      {m.text}
                    </div>

                    {m.role === "assistant" &&
                    (m.maskedCount !== undefined ||
                      m.ignoredCount !== undefined) ? (
                      <div className="row wrap" style={{ gap: 8 }}>
                        <Chip
                          label={`${m.maskedCount ?? 0} values masked`}
                          tone="clear"
                        />
                        {(m.ignoredCount ?? 0) > 0 ? (
                          <Chip
                            label={`${m.ignoredCount} injection cue(s) stripped`}
                            tone="accent"
                          />
                        ) : null}
                      </div>
                    ) : null}

                    {m.consentBlocked ? (
                      <div
                        className="glass-soft row wrap between"
                        style={{
                          padding: 12,
                          borderRadius: 12,
                          gap: 10,
                          borderColor: "rgba(217,119,6,0.4)",
                        }}
                      >
                        <span className="xs muted">
                          {m.consentMessage ??
                            "Consent is currently set to Off for this scope."}
                        </span>
                        <div className="row" style={{ gap: 8 }}>
                          <Button
                            label="Consent settings"
                            size="sm"
                            href="/drive/settings#ai-consent"
                          />
                        </div>
                      </div>
                    ) : null}

                    {m.coverage ? <span className="xs muted">Searched {m.coverage.searchedFiles} of {m.coverage.eligibleFiles} eligible files. Results cover indexed excerpts, not entire documents. {m.coverage.searchedFiles < m.coverage.eligibleFiles ? "Choose a narrower folder to search additional files." : ""}</span> : null}
                    {m.citations ? <AiSourceList citations={m.citations} /> : null}
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault()
                void submitQuestion(draft, folderId || null)
              }}
              className="row"
              style={{
                gap: 8,
                paddingTop: 12,
                borderTop: "1px solid var(--line)",
              }}
            >
              <input
                className="input grow"
                aria-label={
                  folderId
                    ? "Ask about files in selected folder"
                    : "Ask across consented folders"
                }
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={
                  folderId
                    ? "Ask about files in selected folder…"
                    : "Ask across consented folders…"
                }
              />
              <Button
                label={asking ? "Thinking…" : "Ask"}
                icon="send"
                variant="primary"
                type="submit"
                disabled={asking || !draft.trim() || !me || aiMode === "off"}
              />
            </form>
          </section>
        </div>

        {pending ? <AiConsentPrompt pending={pending} onDecision={decide} /> : null}
      </main>
    </div>
  )
}

export default function AskPage() {
  return (
    <React.Suspense
      fallback={
        <div className="app" style={{ minHeight: 900 }}>
          <AppSidebar active="ask" />
          <main className="main">
            <div className="glass card" style={{ padding: 24 }}>
              <span className="sm muted">Loading Ask my files…</span>
            </div>
          </main>
        </div>
      }
    >
      <AskInner />
    </React.Suspense>
  )
}
