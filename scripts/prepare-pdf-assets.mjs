import { cp, mkdir, rm } from 'node:fs/promises'

const source = new URL('../node_modules/pdfjs-dist/', import.meta.url)
const output = new URL('../public/pdf-assets/', import.meta.url)
await rm(output, { recursive: true, force: true })
await mkdir(output, { recursive: true })
await Promise.all(['cmaps', 'standard_fonts', 'wasm'].map((directory) =>
  cp(new URL(directory, source), new URL(directory, output), { recursive: true })
))
