import { readdir, readFile, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'

// Keep the original files for clients without gzip and for range requests.
const assets = new URL('../dist/assets/', import.meta.url)
for (const name of await readdir(assets)) {
  if (!/\.(js|css)$/.test(name)) continue
  const source = await readFile(new URL(name, assets))
  if (source.length < 1024) continue
  const compressed = gzipSync(source)
  if (compressed.length < source.length) {
    await writeFile(new URL(name + '.gz', assets), compressed)
  }
}
