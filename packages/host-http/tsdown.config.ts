import { defineConfig } from 'tsdown'

/** One Host-only library artifact; consumers bundle it into their Node halves. */
export default defineConfig({
  name: '@free-lzj/dsh-host-http',
  entry: { index: 'lib/types/index.js' },
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  dts: false,
  sourcemap: true,
  clean: false,
  outputOptions: { entryFileNames: 'index.js' },
})
