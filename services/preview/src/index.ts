import { createPreviewServer } from "./server.js"

const port = Number(process.env.PORT ?? 8080)

createPreviewServer().listen(port, () => {
  console.log(`Preview service listening on ${port}`)
})
