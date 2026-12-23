import { applySessionEvent, mergeSnapshot, replayMessages } from "./log.js"
import type { LiveEvent, Turn } from "./model.js"

export type TimelineDeps = {
  context(sessionID: string, signal?: AbortSignal): Promise<unknown>
}

export function createTimeline(deps: TimelineDeps) {
  const cache = new Map<string, Turn[]>()

  async function load(sessionID: string, signal?: AbortSignal): Promise<Turn[]> {
    const messages = await deps.context(sessionID, signal)
    return replayMessages(messages)
  }

  async function turns(sessionID: string, signal?: AbortSignal): Promise<Turn[]> {
    const hit = cache.get(sessionID)
    if (hit) return hit
    const loaded = await load(sessionID, signal)
    cache.set(sessionID, loaded)
    return loaded
  }

  async function applyEvent(ev: LiveEvent): Promise<void> {
    const sessionID = ev.data?.sessionID
    if (typeof sessionID !== "string") return
    const type = ev.type ?? ""
    if (!/^session\.(tool|shell|reasoning)\./.test(type)) return
    const current = cache.get(sessionID) ?? []
    let next = applySessionEvent(current, ev, sessionID)
    if (/(tool\.(success|failed)|shell\.ended|reasoning\.ended)/.test(type)) {
      const loaded = await load(sessionID)
      next = mergeSnapshot(next, loaded)
    }
    cache.set(sessionID, next)
  }

  return { turns, applyEvent }
}
