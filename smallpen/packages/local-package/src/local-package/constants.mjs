import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fail } from "@smallpen/core";
import { HISTORY_CACHE_IDLE_MS } from "../history-cache.mjs";

export const execFileAsync = promisify(execFile);

// Writers and waiters refresh their claim file while it exists. When a claim
// owner's PID is alive but its identity cannot be verified (Windows has no
// `ps`, or the claim carries no identity), a claim that stopped refreshing
// belongs to a dead process whose PID was reused.
export const CLAIM_HEARTBEAT_MS = 2000;
export const UNVERIFIED_CLAIM_STALE_MS = 10000;
export const MAX_BATCH_LEDGER_ENTRIES = 500;
// Control files and cached histories are read whole; a huge or endless file
// must fail fast instead of exhausting memory. Undo records can be
// large, so the ledger enforces both byte and record limits on every write.
export const MAX_BATCH_LEDGER_BYTES = 32 * 1024 * 1024;
export const UNREADABLE_BATCH_LEDGER = Symbol("unreadableBatchLedger");
export const BATCH_HISTORY_LIMITS = Object.freeze({
  maxBytes: MAX_BATCH_LEDGER_BYTES,
  maxBatches: MAX_BATCH_LEDGER_ENTRIES,
  maxIdleMs: HISTORY_CACHE_IDLE_MS,
});
export const MAX_CONTROL_FILE_BYTES = 64 * 1024;
// Errors that mean this process cannot create the lock next to the Package.
export const UNWRITABLE_LOCATION_CODES = new Set(["EACCES", "EPERM", "EROFS"]);
