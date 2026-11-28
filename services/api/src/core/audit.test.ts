import assert from "node:assert/strict"
import { test } from "node:test"
import { app } from "../app.js"
import { buildAuditEvent } from "./audit.js"

const event = {
  action: "file.download",
  category: "files" as const,
  title: "Download requested",
  detail: "Temporary access URL issued",
  target: "file-id",
}

test("audit events preserve the actor, target and original timestamp", () => {
  const time = "2026-11-28T10:00:00.000Z"
  const record = buildAuditEvent("event-id", "owner-id", event, time)
  assert.equal(record.actor, "owner-id")
  assert.equal(record.target, event.target)
  assert.equal(record.time, time)
  assert.equal(record.device, null)
  assert.equal(record.ip, null)
})

test("audit events distinguish a recipient from the owner", () => {
  const record = buildAuditEvent("event-id", "owner-id", {
    ...event,
    actor: "recipient",
  })
  assert.equal(record.actor, "recipient")
})

test("audit events reject invalid timestamps and empty targets", () => {
  assert.throws(() => buildAuditEvent("event-id", "owner-id", event, "invalid"))
  assert.throws(() =>
    buildAuditEvent("event-id", "owner-id", { ...event, target: "" })
  )
})

test("the audit endpoint requires authentication", async () => {
  const response = await app.request("/v1/audit")
  assert.equal(response.status, 401)
})

test("the audit endpoint does not expose a client write route", async () => {
  const response = await app.request("/v1/audit", { method: "POST" })
  assert.equal(response.status, 404)
})
