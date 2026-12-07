"use client"

import * as React from "react"
import type {
  EventBus,
  PDFViewer,
} from "pdfjs-dist/legacy/web/pdf_viewer.mjs"
import { Button } from "@workspace/ui/components/glashus"
import "pdfjs-dist/legacy/web/pdf_viewer.css"

/** Widest a page is drawn at 100% zoom outside full screen. */
const READING_WIDTH = 920
/** PDF sizes are in points; the viewer's scale 1 is in CSS pixels. */
const CSS_PER_POINT = 96 / 72

interface Matches {
  current: number
  total: number
}

/**
 * pdf.js draws the pages, the selectable text over them, and finds words in
 * them. This adds the controls in the app's own style.
 */
export function PdfView({
  url,
  zoom,
  wide,
  tools,
}: {
  url: string
  zoom: number
  /** Fill the whole width (full screen). */
  wide: boolean
  tools: React.ReactNode
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const pagesRef = React.useRef<HTMLDivElement>(null)
  const viewerRef = React.useRef<{
    viewer: PDFViewer
    bus: EventBus
  } | null>(null)
  const searchRef = React.useRef<HTMLInputElement>(null)

  const [loaded, setLoaded] = React.useState<{
    url: string
    total: number
    pageWidth: number
  } | null>(null)
  const [failedUrl, setFailedUrl] = React.useState<string | null>(null)
  const [page, setPage] = React.useState(1)
  const [space, setSpace] = React.useState(0)
  const [searching, setSearching] = React.useState(false)
  const [query, setQuery] = React.useState("")
  const [matches, setMatches] = React.useState<Matches>({
    current: 0,
    total: 0,
  })

  React.useEffect(() => {
    const container = scrollRef.current
    const pages = pagesRef.current
    if (!container || !pages) return
    const abort = new AbortController()
    let destroy: (() => void) | null = null

    void (async () => {
      try {
        const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs")
        // Reads the library loaded above, so it must come second.
        const parts = await import("pdfjs-dist/legacy/web/pdf_viewer.mjs")
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/legacy/build/pdf.worker.mjs",
          import.meta.url
        ).toString()

        // Read the whole file at once: the signed URL expires after about
        // 60 s, so fetching page by page would fail while the user reads.
        const response = await fetch(url, { signal: abort.signal })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const data = new Uint8Array(await response.arrayBuffer())
        if (abort.signal.aborted) return

        const task = pdfjs.getDocument({
          data,
          cMapUrl: "/pdfjs/cmaps/",
          standardFontDataUrl: "/pdfjs/standard_fonts/",
          wasmUrl: "/pdfjs/wasm/",
        })
        destroy = () => void task.destroy()
        const doc = await task.promise
        const first = (await doc.getPage(1)).getViewport({ scale: 1 })
        if (abort.signal.aborted) return

        const bus = new parts.EventBus()
        const links = new parts.PDFLinkService({
          eventBus: bus,
          externalLinkTarget: parts.LinkTarget.BLANK,
        })
        const find = new parts.PDFFindController({
          eventBus: bus,
          linkService: links,
        })
        const viewer = new parts.PDFViewer({
          container,
          viewer: pages,
          eventBus: bus,
          linkService: links,
          findController: find,
          // Reading only: no drawing on the file and no filling forms.
          annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
          annotationMode: pdfjs.AnnotationMode.ENABLE,
          // Removes its listeners on close. Missing from the types.
          ...({ abortSignal: abort.signal } as object),
        })
        links.setViewer(viewer)

        bus.on("pagesinit", () => {
          setPage(1)
          setLoaded({ url, total: doc.numPages, pageWidth: first.width })
        })
        bus.on("pagechanging", (e: { pageNumber: number }) =>
          setPage(e.pageNumber)
        )
        const count = (e: { matchesCount: Matches }) =>
          setMatches(e.matchesCount)
        bus.on("updatefindmatchescount", count)
        bus.on("updatefindcontrolstate", count)

        viewer.setDocument(doc)
        links.setDocument(doc)
        viewerRef.current = { viewer, bus }
        destroy = () => {
          viewer.setDocument(null as never)
          void task.destroy()
        }
      } catch {
        if (!abort.signal.aborted) setFailedUrl(url)
      }
    })()

    return () => {
      abort.abort()
      viewerRef.current = null
      destroy?.()
      pages.replaceChildren()
    }
  }, [url])

  React.useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const observer = new ResizeObserver(() => setSpace(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const current = loaded?.url === url ? loaded : null

  React.useEffect(() => {
    const viewer = viewerRef.current?.viewer
    if (!viewer || !current || space === 0) return
    const fit = space - 32
    const width = wide ? fit : Math.min(fit, READING_WIDTH)
    viewer.currentScale =
      (width / (current.pageWidth * CSS_PER_POINT)) * (zoom / 100)
  }, [current, space, wide, zoom])

  const find = (text: string, type: "" | "again", findPrevious = false) =>
    viewerRef.current?.bus.dispatch("find", {
      source: window,
      type,
      query: text,
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious,
    })

  const closeSearch = () => {
    setSearching(false)
    setQuery("")
    setMatches({ current: 0, total: 0 })
    viewerRef.current?.bus.dispatch("findbarclose", { source: window })
  }

  // Ctrl/Cmd+F searches the file; the browser's own search cannot see
  // pages that are not drawn yet.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "f") return
      e.preventDefault()
      setSearching(true)
      searchRef.current?.select()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const goTo = (number: number) => {
    const viewer = viewerRef.current?.viewer
    if (viewer) viewer.currentPageNumber = number
  }

  return (
    <div className="pdf">
      <div ref={scrollRef} className="pdf-scroll" tabIndex={0}>
        <div ref={pagesRef} className="pdfViewer" />
      </div>

      {failedUrl === url ? (
        <p className="pdf-status sm muted" role="alert">
          Could not show this PDF here. Open it in a new tab or download it.
        </p>
      ) : !current ? (
        <p className="pdf-status sm muted" role="status">
          Loading PDF…
        </p>
      ) : null}

      {searching ? (
        <div className="pdf-search glass-menu" role="search">
          <input
            ref={searchRef}
            autoFocus
            value={query}
            placeholder="Search in file"
            aria-label="Search in file"
            onChange={(e) => {
              setQuery(e.target.value)
              find(e.target.value, "")
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") find(query, "again", e.shiftKey)
              if (e.key === "Escape") {
                // Close the search only, not full screen as well.
                e.stopPropagation()
                closeSearch()
              }
            }}
          />
          <span className="xs muted viewer-count" aria-live="polite">
            {!query
              ? ""
              : matches.total
                ? `${matches.current} of ${matches.total}`
                : "No match"}
          </span>
          <Button
            label="Previous match"
            variant="ghost"
            size="sm"
            icon="chevL"
            iconOnly
            disabled={!matches.total}
            onClick={() => find(query, "again", true)}
          />
          <Button
            label="Next match"
            variant="ghost"
            size="sm"
            icon="chevR"
            iconOnly
            disabled={!matches.total}
            onClick={() => find(query, "again")}
          />
          <Button
            label="Close search"
            variant="ghost"
            size="sm"
            icon="x"
            iconOnly
            onClick={closeSearch}
          />
        </div>
      ) : null}

      <div className="viewer-tools glass-menu">
        {current ? (
          <>
            <Button
              label="Previous page"
              variant="ghost"
              size="sm"
              icon="chevL"
              iconOnly
              disabled={page <= 1}
              onClick={() => goTo(page - 1)}
            />
            <span className="sm m viewer-count">
              {page} / {current.total}
            </span>
            <Button
              label="Next page"
              variant="ghost"
              size="sm"
              icon="chevR"
              iconOnly
              disabled={page >= current.total}
              onClick={() => goTo(page + 1)}
            />
            <span className="viewer-sep" />
            <Button
              label="Search in file"
              title="Search in file"
              variant="ghost"
              size="sm"
              icon="search"
              iconOnly
              aria-pressed={searching}
              onClick={() => (searching ? closeSearch() : setSearching(true))}
            />
          </>
        ) : null}
        {tools}
      </div>
    </div>
  )
}
