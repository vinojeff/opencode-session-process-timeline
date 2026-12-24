export type RpcTurn = {
  id?: string
  text?: string
  time?: number
  events?: unknown[]
}

/** Host RPC HTTP body is `{ output: T }`; some clients may still unwrap to T. */
export function turnsFromRpcJson(json: unknown): RpcTurn[] {
  const body = json && typeof json === "object" ? (json as Record<string, unknown>) : undefined
  const payload = body && "output" in body && body.output && typeof body.output === "object"
    ? (body.output as Record<string, unknown>)
    : body
  const turns = payload?.turns
  return Array.isArray(turns) ? (turns as RpcTurn[]) : []
}
