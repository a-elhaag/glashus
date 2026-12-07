"use client"

import { useRouter } from "next/navigation"
import { Sidebar } from "@workspace/ui/components/glashus"
import { useAuth } from "@/components/providers"
import { formatBytes } from "@/lib/format"
import { recentAlerts } from "@/lib/security-alerts"
import { useAudit, useFiles, useMe, useShares } from "@/lib/queries"

export function AppSidebar({ active }: { active: string }) {
  const router = useRouter()
  const { user, signOutUser } = useAuth()
  const meQuery = useMe()
  const sharesQuery = useShares()
  const filesQuery = useFiles({ trashed: false })
  const auditQuery = useAudit()
  const noticeCount =
    (filesQuery.data?.filter((f) => f.scanStatus !== "clean").length ?? 0) +
    recentAlerts(auditQuery.data ?? []).length

  const bytesUsed = meQuery.data?.user.bytesUsed ?? 0
  const quotaBytes =
    meQuery.data?.user.storageQuotaBytes ?? 10 * 1024 * 1024 * 1024
  const storagePercent =
    quotaBytes > 0 ? Math.min(100, Math.round((bytesUsed / quotaBytes) * 100)) : 0
  const storageText = `${formatBytes(bytesUsed)} of ${formatBytes(quotaBytes)}`
  const sharedCount =
    sharesQuery.data?.filter((s) => !s.revokedAt).length ?? 0

  return (
    <Sidebar
      active={active}
      storageText={storageText}
      storagePercent={storagePercent}
      sharedCount={sharedCount}
      noticeCount={noticeCount}
      userEmail={meQuery.data?.user.email || user?.email || null}
      onSignOut={async () => {
        await signOutUser()
        router.replace("/auth")
      }}
    />
  )
}
