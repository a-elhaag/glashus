"use client"

import * as React from "react"
import { useRouter } from "next/navigation"

const OVERLAY = ".scrim, .menu, .toast, dialog"

/**
 * App-wide motion glue, so no screen has to change:
 * records where the last click was (overlays genie out of it), turns plain
 * <a> clicks into client navigations (so view transitions can run), and
 * replays a copy of a removed overlay so closing animates too.
 */
export function Motion({ children }: { children: React.ReactNode }) {
  const router = useRouter()

  React.useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      const { style } = document.documentElement
      style.setProperty("--gx", `${e.clientX - innerWidth / 2}px`)
      style.setProperty("--gy", `${e.clientY - innerHeight / 2}px`)
    }
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = (e.target as Element).closest("a[href]")
      if (!(a instanceof HTMLAnchorElement) || a.target || a.origin !== location.origin) return
      if (a.hasAttribute("download") || a.ariaDisabled || a.pathname === location.pathname) return
      e.preventDefault()
      router.push(a.pathname + a.search + a.hash)
    }
    // ponytail: a DOM copy stands in for the removed node; use React
    // <ViewTransition> per overlay if a copy ever looks wrong.
    const observer = new MutationObserver((records) => {
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return
      for (const { target, removedNodes } of records) {
        for (const node of removedNodes) {
          if (!(node instanceof HTMLElement) || !node.matches(OVERLAY)) continue
          if (node.classList.contains("gl-closing") || !target.isConnected) continue
          const ghost = node.cloneNode(true) as HTMLElement
          ghost.classList.add("gl-closing")
          ghost.inert = true
          ghost.ariaHidden = "true"
          for (const el of [ghost, ...ghost.querySelectorAll("[id]")]) el.removeAttribute("id")
          target.appendChild(ghost)
          if (ghost instanceof HTMLDialogElement) {
            ghost.removeAttribute("open")
            ghost.showModal()
          }
          setTimeout(() => ghost.remove(), 260)
        }
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    addEventListener("pointerdown", onPointer, true)
    addEventListener("click", onClick)
    return () => {
      observer.disconnect()
      removeEventListener("pointerdown", onPointer, true)
      removeEventListener("click", onClick)
    }
  }, [router])

  return <React.ViewTransition>{children}</React.ViewTransition>
}
