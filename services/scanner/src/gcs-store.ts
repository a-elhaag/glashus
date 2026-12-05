import { Storage } from "@google-cloud/storage"

import type { MirrorStore } from "./db-mirror.js"

export function gcsStore(bucketName: string): MirrorStore {
  const bucket = new Storage().bucket(bucketName)

  return {
    async list() {
      const [files] = await bucket.getFiles()
      return files.map((file) => file.name)
    },
    async download(name, destination) {
      await bucket.file(name).download({ destination })
    },
    async upload(source, name) {
      await bucket.upload(source, { destination: name })
    },
    async remove(name) {
      await bucket.file(name).delete()
    },
  }
}
