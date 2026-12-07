import { cpSync } from "node:fs"
import type { NextConfig } from "next"

// The PDF viewer loads these at run time, for fonts and scanned images.
for (const dir of ["cmaps", "standard_fonts", "wasm"]) {
  cpSync(`node_modules/pdfjs-dist/${dir}`, `public/pdfjs/${dir}`, {
    recursive: true,
  })
}

const nextConfig: NextConfig = {
  output: "standalone",
  transpilePackages: ["@workspace/ui", "@workspace/schema", "@workspace/sdk"],
}

export default nextConfig
