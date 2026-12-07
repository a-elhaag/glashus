import { GoogleAuth } from "google-auth-library"

export type DeliveryDeletion = { name: string; generation: string; expiresAt: number }

/** Enqueue a single authenticated cleanup request; no polling or idle jobs. */
export async function scheduleDeliveryDeletion(task: DeliveryDeletion): Promise<void> {
  const project = process.env.GCP_PROJECT_ID
  const location = process.env.DELIVERY_TASKS_LOCATION
  const queue = process.env.DELIVERY_TASKS_QUEUE
  const target = process.env.DELIVERY_CLEANUP_URL
  const invoker = process.env.DELIVERY_TASKS_INVOKER_EMAIL
  if (!project || !location || !queue || !target || !invoker) throw new Error("Delivery cleanup queue is not configured")
  const url = new URL(target)
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("Invalid private cleanup URL")
  const client = await new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] }).getClient()
  const parent = `projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/queues/${encodeURIComponent(queue)}`
  await client.request({
    method: "POST",
    url: `https://cloudtasks.googleapis.com/v2/${parent}/tasks`,
    data: { task: {
      scheduleTime: new Date(task.expiresAt).toISOString(),
      httpRequest: {
        httpMethod: "POST",
        url: url.toString(),
        headers: { "Content-Type": "application/json" },
        oidcToken: { serviceAccountEmail: invoker, audience: url.origin },
        body: Buffer.from(JSON.stringify(task)).toString("base64"),
      },
    } },
  })
}
