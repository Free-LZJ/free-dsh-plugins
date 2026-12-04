/**
 * The rule engine's HTTP data face.
 *
 * Kept apart from `rules.tsx`: the workbench needs this source even while the
 * home page is open, but it must not pull the flow editor and React Flow into
 * the eager client bundle.
 *
 * @module @free-lzj/dsh-workbench/client/triage-http
 */

import type {
  TriageBand,
  TriageFlow,
  TriageNodeType,
  TriageResult,
  TriageRules,
  TriageRun,
  TriageSource,
  TriageTest,
} from './rules.tsx'

/** Where the engine answers: this package's own Host half, under its own prefix. */
export const RULES_PREFIX = '/dsh-workbench/rules'

/** Header every rules write must carry, as the workbench Host requires. */
export const RULES_MUTATION_HEADER = 'x-dsh-workbench'

/** The engine is not answering at all. */
export class TriageUnavailable extends Error {
  constructor(readonly status: number) {
    super(`the rule engine is not answering (HTTP ${String(status)})`)
    this.name = 'TriageUnavailable'
  }
}

/**
 * Read and write the rule engine over its HTTP surface.
 * @returns the source the view is driven by.
 */
export function createTriageSource(): TriageSource {
  /** One GET against the engine, throwing {@link TriageUnavailable} when absent. */
  const read = async <T,>(path: string): Promise<T> => {
    const response = await fetch(`${RULES_PREFIX}${path}`, { cache: 'no-store' })
    if (!response.ok) throw new TriageUnavailable(response.status)
    return await response.json() as T
  }

  /** One guarded POST against the engine. */
  const write = async (path: string, body: unknown): Promise<TriageResult> => {
    const response = await fetch(`${RULES_PREFIX}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [RULES_MUTATION_HEADER]: '1' },
      body: JSON.stringify(body),
    })
    const payload = await response.json().catch(() => ({})) as Omit<TriageResult, 'ok'> & { error?: unknown }
    if (response.ok) return { ...payload, ok: true }
    return { ok: false, message: typeof payload.error === 'string' ? payload.error : `HTTP ${String(response.status)}` }
  }

  return {
    rules: async () => await read<TriageRules>('/state'),
    runs: async () => (await read<{ runs: readonly TriageRun[] }>('/runs')).runs,
    flow: async (focus) => await read<{
      flows: readonly TriageFlow[]
      bands: Readonly<Record<string, readonly TriageBand[]>>
      error?: string
    }>(
      focus === undefined ? '/flow' : '/flow?focus=' + encodeURIComponent(focus),
    ),
    nodeTypes: async () => (await read<{ types: readonly TriageNodeType[] }>('/node-types')).types,
    saveFlowNode: async (patch) => await write('/flow/save', patch),
    saveFlowParams: async (input) => await write('/flow/params', input),
    autoLayout: async (input) => await write('/flow/layout', input),
    addFlowNode: async (input) => await write('/flow/node', { action: 'add', ...input }),
    createFlow: async (name, connector) =>
      await write('/flow/node', { action: 'newFlow', name, ...(connector === undefined ? {} : { connector }) }),
    addFlowScaffold: async (flowId) => await write('/flow/node', { action: 'scaffold', flowId }),
    scaffoldFlows: async () => await write('/flow/node', { action: 'scaffold' }),
    removeFlowNode: async (nodeId, flowId) =>
      await write('/flow/node', { action: 'remove', nodeId, ...(flowId === undefined ? {} : { flowId }) }),
    relinkFlowEdge: async (input) => await write('/flow/node', { action: 'link', ...input }),
    moveFlowEdge: async (input) => await write('/flow/node', { action: 'order', ...input }),
    addFlowEdge: async (input) => await write('/flow/node', { action: 'connect', ...input }),
    saveFlowEdge: async (input) => await write('/flow/node', { action: 'when', ...input }),
    addRule: async (input) => await write('/flow/node', { action: 'rule', ...input }),
    setEnabled: async (ruleId, enabled) => await write('/enable', { ruleId, enabled }),
    movePriority: async (ruleId, direction) => await write('/priority', { ruleId, direction }),
    setCondition: async (ruleId, conditionIndex, values) =>
      await write('/condition', { ruleId, conditionIndex, values }),
    undo: async (runId) => await write('/undo', { runId }),
    acknowledge: async (runId, acknowledged = true) => await write('/ack', { runId, acknowledged }),
    testRun: async (ref) => {
      const response = await fetch(`${RULES_PREFIX}/test`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [RULES_MUTATION_HEADER]: '1' },
        body: JSON.stringify(ref),
      })
      if (!response.ok) {
        const payload = await response.json().catch(() => ({})) as { error?: unknown }
        return { ok: false, message: typeof payload.error === 'string' ? payload.error : `HTTP ${String(response.status)}` }
      }
      return { ok: true, result: await response.json() as TriageTest }
    },
  }
}
