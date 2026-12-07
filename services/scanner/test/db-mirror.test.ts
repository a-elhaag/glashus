import assert from "node:assert/strict"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"

import {
  pullDatabase,
  pushDatabase,
  type MirrorStore,
} from "../src/db-mirror.js"

function memoryStore(initial: Record<string, string>) {
  const objects = new Map(Object.entries(initial))
  const store: MirrorStore = {
    async list() {
      return [...objects.keys()]
    },
    async download(name, destination) {
      await writeFile(destination, objects.get(name) ?? "")
    },
    async upload(source, name) {
      objects.set(name, await readFile(source, "utf8"))
    },
    async remove(name) {
      objects.delete(name)
    },
  }
  return { store, objects }
}

async function directoryWith(t: TestContext, files: Record<string, string>) {
  const directory = await mkdtemp(join(tmpdir(), "scanner-db-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(directory, name), content)
  }
  return directory
}

test("pull copies database files and drops superseded ones", async (t) => {
  const { store } = memoryStore({
    "main.cvd": "main",
    "daily.cld": "new",
    "notes.txt": "ignored",
  })
  const directory = await directoryWith(t, {
    "daily.cvd": "old",
    "freshclam.dat": "keep",
  })

  await pullDatabase(store, directory)

  assert.deepEqual((await readdir(directory)).sort(), [
    "daily.cld",
    "freshclam.dat",
    "main.cvd",
  ])
  assert.equal(await readFile(join(directory, "daily.cld"), "utf8"), "new")
})

test("pull from an empty mirror keeps the local files", async (t) => {
  const { store } = memoryStore({})
  const directory = await directoryWith(t, { "main.cvd": "local","daily.cvd": "local", })

  assert.deepEqual(await pullDatabase(store, directory), [])
  assert.deepEqual(await readdir(directory), ["main.cvd"])
})

test("push uploads the database and removes superseded objects", async (t) => {
  const { store, objects } = memoryStore({ "daily.cvd": "old" })
  const directory = await directoryWith(t, {
    "main.cvd": "main",
    "daily.cld": "new",
    "freshclam.dat": "private",
  })

  await pushDatabase(store, directory)

  assert.deepEqual([...objects.keys()].sort(), ["daily.cld", "main.cvd"])
})

test("push refuses an incomplete database", async (t) => {
  const { store, objects } = memoryStore({ "daily.cvd": "good" })
  const directory = await directoryWith(t, { "main.cvd": "main" })

  await assert.rejects(pushDatabase(store, directory), /missing daily/)
  assert.deepEqual([...objects.keys()], ["daily.cvd"])
})
