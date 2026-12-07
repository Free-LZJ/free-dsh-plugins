import { defineConfig } from 'tsdown'

/**
 * The module specifiers the DeepSeek Harness Web shell seeds into its client
 * module table (the shared browser platform). A client bundle must import these
 * rather than inline a second React or a second slot registry.
 */
const PLATFORM_MODULES: readonly string[] = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
]

/**
 * @param specifier - module specifier the bundle reached.
 * @returns whether the shell's module table answers this specifier.
 */
const isPlatformModule = (specifier: string): boolean => PLATFORM_MODULES.includes(specifier)

/** The package name a browser bundle registers itself under in the shell's module table. */
const PACKAGE_NAME = '@free-lzj/dsh-workbench'

/** Browser constants shared by the eager entry and its optional flow module. */
const CLIENT_DEFINE = {
  'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'),
  'import.meta.env.MODE': JSON.stringify(process.env.NODE_ENV ?? 'production'),
  'import.meta.env': JSON.stringify({ MODE: process.env.NODE_ENV ?? 'production' }),
}

/** One browser closure factory registered under the package's module id. */
function browserFace(name: string, entry: Record<string, string>, fileName: string, chunk?: string) {
  return {
    name: `${PACKAGE_NAME}/${name}`,
    entry,
    outDir: 'lib',
    format: 'cjs' as const,
    platform: 'browser' as const,
    dts: false,
    sourcemap: true,
    clean: false,
    deps: { neverBundle: isPlatformModule, alwaysBundle: (specifier: string) => !isPlatformModule(specifier) },
    define: CLIENT_DEFINE,
    outputOptions: {
      entryFileNames: fileName,
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(PACKAGE_NAME)}, `
        + `${chunk === undefined ? '' : `chunk: ${JSON.stringify(chunk)}, `}factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  }
}

/**
 * Two artifacts from one build.
 *
 * 1. The **Host** plugin the Loader row mounts (ESM for Node).
 * 2. The **page** plugin the shell fetches and evaluates as a closure factory,
 *    registered with the module table under this package's name.
 */
export default defineConfig([
  {
    name: `${PACKAGE_NAME}/node`,
    // Bundle what tsc emitted, not the sources: that pass rewrites the `.ts`
    // specifiers this repository writes for local imports into the `.js` ones a
    // Node consumer can resolve.
    entry: { index: 'lib/types/index.js' },
    outDir: 'lib',
    format: 'esm',
    platform: 'node',
    dts: false,
    sourcemap: true,
    clean: false,
    outputOptions: { entryFileNames: 'index.js' },
  },
  {
    // The task-milestone tool, mounted **only** by the `workbench-task` agent
    // preset: the tool it registers has to stay invisible to every other
    // conversation, so it cannot ride along with the global host entry.
    name: `${PACKAGE_NAME}/preset-milestone`,
    entry: { 'preset-milestone': 'lib/types/preset/milestone.js' },
    outDir: 'lib',
    format: 'esm',
    platform: 'node',
    dts: false,
    sourcemap: true,
    clean: false,
    outputOptions: { entryFileNames: 'preset-milestone.js' },
  },
  // Eager shell. It has no code-split siblings, so the installed module table
  // never has to preload a static dependency before materializing this entry.
  browserFace('client', { client: 'lib/types/client/index.js' }, 'client.js'),
  // Heavy pages are fetched on first use through require.async and register as
  // one self-contained package chunk.
  browserFace('flow-pages', { 'flow-pages': 'lib/types/client/flow-pages.js' }, 'client.flow-pages.js', 'client.flow-pages.js'),
])
