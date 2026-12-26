import type { Call, CallOutcomeSnapshot } from "@workspace/db/schema";
import { CALL_WINDOW_MS } from "./certificationEngine";

type PriorCall = Pick<Call, "calledAt" | "mint">;
type Checkpoint = Pick<CallOutcomeSnapshot, "capturedAt" | "targetAt" | "mint" | "pairDead">;

// A late quote can be a valid raw outcome without counting toward a caller's
// prior record. Use the actual observation time, never the requested horizon.
export function inPriorCallWindow(call: PriorCall, observedAt: Date, decisionMs: number) {
  const start = call.calledAt.getTime();
  const observed = observedAt.getTime();
  return observed > start && observed <= start + CALL_WINDOW_MS && observed <= decisionMs;
}

// Both callers already require a priced, liquid checkpoint with a return.
export function isPriorCheckpoint(call: PriorCall, snap: Checkpoint, decisionMs: number) {
  return snap.mint === call.mint && snap.pairDead === false &&
    snap.capturedAt >= snap.targetAt && inPriorCallWindow(call, snap.capturedAt, decisionMs);
}
