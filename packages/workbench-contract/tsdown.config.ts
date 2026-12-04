import { defineConfig } from 'tsdown'

/**
 * One neutral library artifact. Every import in the source is type-only, so
 * consuming browser bundles inline a module with no runtime dependencies.
 */
export default defineConfig({
  name: '@free-lzj/dsh-workbench-contract',
  entry: { index: 'lib/types/index.js' },
  outDir: 'lib',
  format: 'esm',
  platform: 'neutral',
  dts: false,
  sourcemap: true,
  clean: false,
  outputOptions: { entryFileNames: 'index.js' },
})
