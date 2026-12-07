/**
 * 服务那一层的能力：宿主挂了哪些服务，目录里就有什么。
 *
 * 清单是**生成的**（见 `services.generated.ts`），可用性是**现问的**：同一个构建，
 * 装不装某个插件决定这些服务在不在。两个信息分开，页面才能诚实地写「本部署没有」。
 *
 * @module @free-lzj/dsh-workbench/abilities/catalog/services
 */

import type { AbilityEntry } from '../protocol.ts'
import { GENERATED_SERVICES, type GeneratedService } from './services.generated.ts'

/**
 * 现在允许当成工作流动作调用的服务。
 *
 * **这一版是空的**：能看见 ≠ 能调用，先把目录做对，再一条条开。白名单而不是黑名单，
 * 因为「默认能调」意味着以后谁挂了个危险服务就自动成了可执行动作。
 */
export const CALLABLE_SERVICES: readonly string[] = []

/**
 * 把服务清单翻成目录条目。
 * @param get - 取宿主服务（`ctx.get`）；它同时是「这个部署有没有」的判据。
 * @param services - 清单，测试注入用；缺省是生成的那份。
 * @returns 条目。
 */
export function serviceAbilities(
  get: (name: string) => unknown,
  services: readonly GeneratedService[] = GENERATED_SERVICES,
): readonly AbilityEntry[] {
  const callable = new Set(CALLABLE_SERVICES)
  return services.map(service => ({
    id: `svc:${service.name}`,
    title: service.name,
    group: service.group,
    summary: service.summary,
    // 服务是宿主自己挂的：这一层不存在第三方归属，也不指望它认得自己的插件。
    origin: { kind: 'host' as const, label: 'DSH 宿主' },
    source: 'service' as const,
    callable: callable.has(service.name),
    available: get(service.name) !== undefined,
    needs: [service.name],
  }))
}
