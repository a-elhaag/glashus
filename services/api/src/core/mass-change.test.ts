import assert from "node:assert/strict"
import { test } from "node:test"

import {
  detectMassChange,
  MASS_CHANGE_WINDOW_MS,
  NEW_DEVICE_AGE_MS,
  type FileChange,
} from "./mass-change.js"

const now = Date.parse("2026-12-04T12:00:00Z")

function changes(count: number, overrides: Partial<FileChange> = {}) {
  return Array.from({ length: count }, () => ({
    deviceId: "laptop",
    time: now - 1000,
    fileCount: 1,
    ...overrides,
  }))
}

function detect(history: FileChange[], deviceFirstSeen: number | null) {
  return detectMassChange({
    changes: history,
    deviceId: "laptop",
    deviceFirstSeen,
    now,
  })
}

test("flags 20 changes from a new device", () => {
  assert.deepEqual(detect(changes(20), now - 60_000), {
    flagged: true,
    fileCount: 20,
  })
})

test("does not flag 19 changes", () => {
  assert.equal(detect(changes(19), now - 60_000).flagged, false)
})

test("a device never seen before counts as new", () => {
  assert.equal(detect(changes(20), null).flagged, true)
})

test("does not flag a device known for a day", () => {
  const result = detect(changes(50), now - NEW_DEVICE_AGE_MS)
  assert.deepEqual(result, { flagged: false, fileCount: 50 })
})

test("counts the files of a bulk request", () => {
  assert.equal(detect(changes(1, { fileCount: 100 }), null).flagged, true)
})

test("counts only changes inside the window", () => {
  const onEdge = changes(10, { time: now - MASS_CHANGE_WINDOW_MS })
  const tooOld = changes(10, { time: now - MASS_CHANGE_WINDOW_MS - 1 })
  const future = changes(10, { time: now + 1 })

  assert.equal(detect([...onEdge, ...tooOld, ...future], null).fileCount, 10)
})

test("does not add up changes from different devices", () => {
  const history = [...changes(10), ...changes(10, { deviceId: "phone" })]
  assert.deepEqual(detect(history, null), { flagged: false, fileCount: 10 })
})
