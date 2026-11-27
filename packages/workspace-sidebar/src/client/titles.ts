/**
 * Title prefetch planning.
 *
 * Session titles live in the controller's projection cells, and the controller
 * only reads them on demand: `refreshProjections` is a one-shot snapshot that
 * short-circuits once the cell reports `ready`. The sidebar therefore cannot
 * subscribe to later title changes — what it can do is make sure a session the
 * user never opened still gets one read, so the row shows the accepted title
 * instead of the cwd basename.
 *
 * The plan keeps that read bounded: ids are asked at most once per mount and a
 * single pass asks at most {@link TITLE_FETCH_LIMIT} sessions, so a workspace
 * with hundreds of sessions does not turn one mount into hundreds of requests.
 */

/** Sessions one pass may ask about. */
export const TITLE_FETCH_LIMIT = 20

/**
 * Pick the sessions still worth asking about.
 * @param asked - ids already requested; the function records the chosen ones.
 * @param ids - candidate session ids, in display order.
 * @param limit - maximum ids this pass may return.
 * @returns the ids to request now, in the given order.
 */
export function planTitleRequests(
  asked: Set<string>,
  ids: readonly string[],
  limit: number = TITLE_FETCH_LIMIT,
): readonly string[] {
  if (limit <= 0) return []
  const picked: string[] = []
  for (const id of ids) {
    if (picked.length >= limit) break
    if (id === '' || asked.has(id)) continue
    asked.add(id)
    picked.push(id)
  }
  return picked
}
