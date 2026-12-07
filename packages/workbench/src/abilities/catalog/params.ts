/**
 * 把任意形态的参数声明收成「名字 / 类型 / 必填 / 说明」四列。
 *
 * 两种形态都要认：工具注册时用的是**参数 map**（`{ title: { type: 'string' } }`），
 * 而 JSON Schema 是 `{ type: 'object', properties, required }`。页面只画摘要，
 * 所以这里不追求保真，只求「别把参数名当类型画错」。
 *
 * @module @free-lzj/dsh-workbench/abilities/catalog/params
 */

import type { AbilityParam } from '../protocol.ts'

/** JSON Schema 的关键字：参数 map 里不会出现这些名字，出现了就说明是 schema。 */
const SCHEMA_KEYS = new Set(['type', 'properties', 'required', 'description', 'additionalProperties', 'items', '$schema', 'oneOf', 'anyOf'])

/** 一个 `type` 字段值收成一句人话。 */
function typeOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const named = value.filter((item): item is string => typeof item === 'string')
    return named.length === 0 ? 'unknown' : named.join(' | ')
  }
  return 'unknown'
}

/** 一条参数。 */
function paramOf(name: string, spec: unknown, required: boolean): AbilityParam {
  if (typeof spec !== 'object' || spec === null) return { name, type: 'unknown', required }
  const record = spec as Record<string, unknown>
  // 三种写法都是「这一格是干什么的」：JSON Schema 的 `description`、`ConfigField` 的
  // `hint` 与 `label`。只认前两种的话，动作参数画出来只有类型、没有一句话。
  const description = record['description'] ?? record['hint'] ?? record['label']
  return {
    name,
    type: typeOf(record['type']),
    required: required || record['required'] === true,
    ...(typeof description === 'string' && description !== '' ? { description } : {}),
  }
}

/**
 * 把一份参数声明收成摘要。
 * @param schema - 参数 map、JSON Schema，或什么都没有。
 * @returns 参数摘要；认不出就是空数组（页面就不画参数那一行）。
 */
export function paramsOf(schema: unknown): readonly AbilityParam[] {
  if (typeof schema !== 'object' || schema === null) return []
  const record = schema as Record<string, unknown>
  const properties = record['properties']
  // JSON Schema：`properties` 是对象就用它；`required` 是名字数组。
  if (typeof properties === 'object' && properties !== null) {
    const required = new Set(
      Array.isArray(record['required'])
        ? record['required'].filter((name): name is string => typeof name === 'string')
        : [],
    )
    return Object.entries(properties as Record<string, unknown>)
      .map(([name, spec]) => paramOf(name, spec, required.has(name)))
  }
  // 空对象、或只有 `type: 'object'` 的 schema：没有参数可画。
  if (record['type'] === 'object') return []
  // 参数 map：每个 key 就是一个参数名；schema 关键字不该被当成参数。
  return Object.entries(record)
    .filter(([name]) => !SCHEMA_KEYS.has(name))
    .map(([name, spec]) => paramOf(name, spec, false))
}
