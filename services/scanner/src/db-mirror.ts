// Copies the ClamAV signature database to and from its private mirror.
import { mkdir, readdir, rename, rm } from "node:fs/promises"
import { join } from "node:path"

const DATABASE_FILE = /^(main|daily|bytecode)\.(cvd|cld)$/

export interface MirrorStore {
  list(): Promise<string[]>
  download(name: string, destination: string): Promise<void>
  upload(source: string, name: string): Promise<void>
  remove(name: string): Promise<void>
}

export function assertCompleteDatabase(names: string[]): void {
  for (const required of ["main", "daily"]) {
    if (!names.some((name) => name.startsWith(`${required}.`))) {
      throw new Error(`Signature database is missing ${required}.cvd or .cld`)
    }
  }
}

async function listStore(store: MirrorStore): Promise<string[]> {
  return (await store.list()).filter((name) => DATABASE_FILE.test(name))
}

async function listDirectory(directory: string): Promise<string[]> {
  return (await readdir(directory)).filter((name) => DATABASE_FILE.test(name))
}

/** Makes the local database match the mirror. An empty mirror changes nothing. */
export async function pullDatabase(
  store: MirrorStore,
  directory: string
): Promise<string[]> {
  await mkdir(directory, { recursive: true })
  const names = await listStore(store)
  if (names.length === 0) return names

  for (const name of names) {
    const partial = join(directory, `${name}.download`)
    await store.download(name, partial)
    await rename(partial, join(directory, name))
  }
  // freshclam switches between .cvd and .cld, so drop the superseded file.
  for (const name of await listDirectory(directory)) {
    if (!names.includes(name)) await rm(join(directory, name))
  }
  return names
}

/** Makes the mirror match the local database. Refuses an incomplete one. */
export async function pushDatabase(
  store: MirrorStore,
  directory: string
): Promise<string[]> {
  const names = await listDirectory(directory)
  assertCompleteDatabase(names)

  for (const name of names) {
    await store.upload(join(directory, name), name)
  }
  for (const name of await listStore(store)) {
    if (!names.includes(name)) await store.remove(name)
  }
  return names
}
