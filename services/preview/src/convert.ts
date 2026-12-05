import { spawn } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import {
  PREVIEW_CONVERT_TIMEOUT_SECONDS,
  PREVIEW_PDF_EXTENSIONS,
} from "@workspace/schema"

export type OfficeType = (typeof PREVIEW_PDF_EXTENSIONS)[number]

export function isOfficeType(value: string): value is OfficeType {
  return (PREVIEW_PDF_EXTENSIONS as readonly string[]).includes(value)
}

/**
 * DOCX, XLSX and PPTX are ZIP packages. Anything else is turned away, so that
 * LibreOffice is not left to guess at some other format.
 */
export function looksLikeOfficeFile(content: Buffer): boolean {
  return content.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
}

export class ConversionError extends Error {
  constructor(
    readonly reason: "failed" | "timeout",
    message: string
  ) {
    super(message)
  }
}

// Written into each new LibreOffice profile.
const PROFILE_SETTINGS = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
</oor:items>
`

function run(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      // Its own process group, so a timeout also stops what it started.
      detached: true,
      stdio: "ignore",
      // Nothing from the service's own environment is passed on.
      env: { PATH: process.env.PATH, HOME: cwd, LANG: "C.UTF-8" },
    })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch {
          // Already gone.
        }
      }
    }, timeoutMs)
    child.on("error", (error) => {
      clearTimeout(timer)
      reject(new ConversionError("failed", error.message))
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      if (timedOut) {
        reject(new ConversionError("timeout", "Conversion took too long."))
      } else if (code !== 0) {
        reject(new ConversionError("failed", `Converter exited with ${code}.`))
      } else {
        resolve()
      }
    })
  })
}

export type ConvertOptions = {
  command?: string
  timeoutMs?: number
}

/**
 * Converts one Office file to PDF with LibreOffice, in a temporary folder with
 * a fresh profile that is removed afterwards.
 */
export async function convertToPdf(
  content: Buffer,
  type: OfficeType,
  options: ConvertOptions = {}
): Promise<Buffer> {
  const {
    command = process.env.SOFFICE_BIN ?? "soffice",
    timeoutMs = PREVIEW_CONVERT_TIMEOUT_SECONDS * 1000,
  } = options
  const dir = await mkdtemp(join(tmpdir(), "preview-"))
  try {
    const profile = join(dir, "profile")
    await mkdir(join(profile, "user"), { recursive: true })
    await writeFile(
      join(profile, "user", "registrymodifications.xcu"),
      PROFILE_SETTINGS
    )
    await writeFile(join(dir, `input.${type}`), content)

    await run(
      command,
      [
        `-env:UserInstallation=${pathToFileURL(profile).href}`,
        "--headless",
        "--norestore",
        "--nolockcheck",
        "--nodefault",
        "--convert-to",
        "pdf",
        "--outdir",
        dir,
        join(dir, `input.${type}`),
      ],
      dir,
      timeoutMs
    )

    // LibreOffice can exit successfully without writing anything.
    const pdf = await readFile(join(dir, "input.pdf")).catch(() => null)
    if (!pdf || pdf.subarray(0, 5).toString() !== "%PDF-") {
      throw new ConversionError("failed", "No PDF was produced.")
    }
    return pdf
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
