/**
 * The workbench contract an adopting plugin imports:
 * `@free-lzj/dsh-workbench/contract`.
 *
 * A second plugin's browser bundle inlines this module, so it reaches for
 * nothing outside itself. Everything here is a type, a string constant, or a
 * function whose whole implementation arrives with the import.
 *
 * @module @free-lzj/dsh-workbench/contract
 */

export { WORKBENCH_SERVICE, workbenchService } from './contract.ts'
export type {
  WorkbenchClientService,
  WorkbenchPanelDescriptor,
  SlotComponent,
  StandalonePanelOptions,
} from './contract.ts'
export { useWorkbenchPanel } from './register.ts'
