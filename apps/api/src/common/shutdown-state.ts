/**
 * Process-wide shutdown flag. Set on SIGTERM so /health/ready can start failing (the ALB then
 * takes this node out of rotation) before the HTTP server stops accepting connections.
 */
let shuttingDown = false;

export function markShuttingDown(): void {
  shuttingDown = true;
}

export function isShuttingDown(): boolean {
  return shuttingDown;
}

/** Test helper only. */
export function resetShutdownState(): void {
  shuttingDown = false;
}
