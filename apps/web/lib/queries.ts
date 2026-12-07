"use client"

import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { SEARCH_MAX_LIMIT, SEARCH_MAX_QUERY_LENGTH } from "@workspace/schema"
import type { components } from "@workspace/sdk"
import { useAuth } from "@/components/providers"
import { glashusApi } from "@/lib/api"

export type FileData = components["schemas"]["FileRecord"]
export type FileVersionData = components["schemas"]["FileVersion"]
export type FindingData = components["schemas"]["Finding"]
export type ShareData = components["schemas"]["ShareRecord"]
export type AuditEventData = components["schemas"]["AuditEvent"]
export type CanaryListData = components["schemas"]["CanaryListResponse"]

export function unwrapApi<T>(res: {
  data?: T
  error?: { error?: { message?: string } }
  response: Response
}): T {
  if (res.data !== undefined) return res.data
  const message =
    res.error?.error?.message ?? `Request failed with HTTP ${res.response.status}`
  throw new Error(message)
}

export function useMe() {
  const { user } = useAuth()
  return useQuery({
    queryKey: ["me", user?.uid],
    enabled: Boolean(user),
    queryFn: async () => unwrapApi(await glashusApi.GET("/v1/me")),
  })
}

export function useExposure() {
  const { user } = useAuth()
  return useQuery({
    queryKey: ["exposure", user?.uid],
    enabled: Boolean(user),
    queryFn: async () => unwrapApi(await glashusApi.GET("/v1/exposure")),
  })
}

// ponytail: polling; Firestore listeners if read quota or 10 s lag hurts.
// React Query pauses it while the tab is hidden.
const LIVE_MS = 10_000

export function useFolders() {
  const { user } = useAuth()
  return useQuery({
    queryKey: ["folders", user?.uid],
    enabled: Boolean(user),
    refetchInterval: LIVE_MS,
    refetchOnWindowFocus: true,
    queryFn: async () =>
      unwrapApi(await glashusApi.GET("/v1/folders")).folders,
  })
}

export function useFiles(options?: {
  folderId?: string
  trashed?: boolean
}) {
  const { user } = useAuth()
  return useQuery({
    queryKey: ["files", user?.uid, options?.folderId ?? "all", options?.trashed ?? false],
    enabled: Boolean(user),
    // Faster while a fresh upload is being scanned.
    refetchInterval: (query) =>
      query.state.data?.some(
        (f) =>
          f.scanStatus === "quarantined" &&
          Date.now() - Date.parse(f.updatedAt) < 10 * 60_000
      )
        ? 3_000
        : LIVE_MS,
    refetchOnWindowFocus: true,
    queryFn: async () =>
      unwrapApi(
        await glashusApi.GET("/v1/files", {
          params: {
            query: {
              ...(options?.folderId ? { folderId: options.folderId } : {}),
              trashed: options?.trashed ? "true" : "false",
            },
          },
        })
      ).files,
  })
}

export function useDriveSearch(input: string, folderId?: string, limit = SEARCH_MAX_LIMIT) {
  const { user } = useAuth()
  const q = input.trim()
  const [debounced, setDebounced] = useState("")
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(q), 250)
    return () => clearTimeout(timer)
  }, [q])
  const tooLong = q.length > SEARCH_MAX_QUERY_LENGTH
  const ready = Boolean(q && !tooLong && q === debounced)
  const result = useQuery({
    queryKey: ["drive-search", user?.uid, q, folderId, limit],
    enabled: Boolean(user && ready),
    queryFn: async ({ signal }) =>
      unwrapApi(await glashusApi.GET("/v1/search", {
        params: { query: { q, folderId, limit } },
        signal,
      })),
  })
  return {
    data: user && ready && !result.isError ? result.data : undefined,
    loading: Boolean(user && q && !tooLong && (!ready || result.isPending || result.isFetching)),
    error: tooLong
      ? `Search must be ${SEARCH_MAX_QUERY_LENGTH} characters or fewer.`
      : ready && result.isError
        ? result.error.message
        : null,
  }
}

export function useShares() {
  const { user } = useAuth()
  return useQuery({
    queryKey: ["shares", user?.uid],
    enabled: Boolean(user),
    queryFn: async () =>
      unwrapApi(await glashusApi.GET("/v1/shares")).shares,
  })
}

export function useIncomingShares() {
  const { user } = useAuth()
  return useQuery({
    queryKey: ["shares-incoming", user?.uid],
    enabled: Boolean(user),
    queryFn: async () =>
      unwrapApi(await glashusApi.GET("/v1/shares/incoming")).shares,
  })
}

export function useAudit() {
  const { user } = useAuth()
  return useQuery({
    queryKey: ["audit", user?.uid],
    // Slower than files: the log is long and warnings are rare.
    refetchInterval: 3 * LIVE_MS,
    enabled: Boolean(user),
    queryFn: async () =>
      unwrapApi(await glashusApi.GET("/v1/audit")).events,
  })
}

export function useCanaries() {
  const { user } = useAuth()
  return useQuery({
    queryKey: ["canaries", user?.uid],
    enabled: Boolean(user),
    queryFn: async () => unwrapApi(await glashusApi.GET("/v1/canaries")),
  })
}

export function useFileVersions(fileId: string | null) {
  const { user } = useAuth()
  return useQuery({
    queryKey: ["versions", user?.uid, fileId],
    enabled: Boolean(user && fileId),
    queryFn: async () => {
      if (!fileId) return []
      return unwrapApi(
        await glashusApi.GET("/v1/files/{id}/versions", {
          params: { path: { id: fileId } },
        })
      ).versions
    },
  })
}

export function useInvalidateDrive() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: ["me"] })
    void queryClient.invalidateQueries({ queryKey: ["exposure"] })
    void queryClient.invalidateQueries({ queryKey: ["folders"] })
    void queryClient.invalidateQueries({ queryKey: ["files"] })
    void queryClient.invalidateQueries({ queryKey: ["drive-search"] })
    void queryClient.invalidateQueries({ queryKey: ["shares"] })
    void queryClient.invalidateQueries({ queryKey: ["shares-incoming"] })
    void queryClient.invalidateQueries({ queryKey: ["audit"] })
    void queryClient.invalidateQueries({ queryKey: ["canaries"] })
    void queryClient.invalidateQueries({ queryKey: ["versions"] })
  }
}

function putFileWithProgress(
  url: string,
  file: File,
  contentType: string,
  onProgress?: (percent: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", url, true)
    xhr.setRequestHeader("Content-Type", contentType)
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress?.(Math.min(99, Math.round((ev.loaded / ev.total) * 100)))
      }
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100)
        resolve()
      } else {
        reject(new Error(`Quarantine upload failed (HTTP ${xhr.status}).`))
      }
    }
    xhr.onerror = () => {
      reject(new Error("Network error uploading file to quarantine."))
    }
    xhr.send(file)
  })
}

export async function uploadFileToGlashus(
  file: File,
  folderId: string | null,
  callbacks?: {
    onStage?: (stage: "uploading" | "scanning") => void
    onProgress?: (percent: number) => void
  }
) {
  const contentType = file.type || "application/octet-stream"
  callbacks?.onStage?.("uploading")

  const { fileId, uploadUrl } = unwrapApi(
    await glashusApi.POST("/v1/files/upload-url", {
      body: {
        name: file.name,
        folderId,
        mime: contentType,
        size: Math.max(1, file.size),
      },
    })
  )

  await putFileWithProgress(uploadUrl, file, contentType, callbacks?.onProgress)
  callbacks?.onStage?.("scanning")

  for (let attempt = 0; attempt < 120; attempt++) {
    const result = unwrapApi(await glashusApi.POST("/v1/files/{id}/complete-upload", { params: { path: { id: fileId } } }))
    if (result.file.scanStatus !== "quarantined") return result
    await new Promise(resolve => setTimeout(resolve, 2500))
  }
  throw new Error("Scan still pending. Check the file in Drive later.")
}

export async function uploadNewFileVersion(
  fileId: string,
  file: File,
  callbacks?: {
    onStage?: (stage: "uploading" | "scanning") => void
    onProgress?: (percent: number) => void
  }
) {
  const contentType = file.type || "application/octet-stream"
  callbacks?.onStage?.("uploading")

  const { uploadUrl } = unwrapApi(
    await glashusApi.POST("/v1/files/{id}/versions/upload-url", {
      params: { path: { id: fileId } },
      body: {
        mime: contentType,
        size: Math.max(1, file.size),
      },
    })
  )

  await putFileWithProgress(uploadUrl, file, contentType, callbacks?.onProgress)
  callbacks?.onStage?.("scanning")

  for (let attempt = 0; attempt < 120; attempt++) {
    const result = unwrapApi(await glashusApi.POST("/v1/files/{id}/versions/complete-upload", { params: { path: { id: fileId } } }))
    if (result.file.scanStatus !== "quarantined") return result
    await new Promise(resolve => setTimeout(resolve, 2500))
  }
  throw new Error("Version scan still pending. Check the file in Drive later.")
}

export async function restoreFileVersion(fileId: string, version: number) {
  return unwrapApi(
    await glashusApi.POST("/v1/files/{id}/versions/{n}/restore", {
      params: { path: { id: fileId, n: version } },
    })
  )
}
