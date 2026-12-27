/**
 * Whether this process is a replica of a primary account log. Muse sessions are
 * owned by the primary, so a replica must not run its own Muse login: a second
 * login revokes the token the other node is using.
 */
let replicaActive = false

export function setReplicaSyncActive(value: boolean): void {
  replicaActive = value
}

export function isReplicaSyncActive(): boolean {
  return replicaActive
}
