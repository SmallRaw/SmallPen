import { Worker } from "node:worker_threads";
import { listTokenThemes } from "@smallpen/core";

// A renderer that panicked or ran out of memory stays broken in its worker.
const RENDERER_FAILURE = /panic|wasm|render_failed|validation_worker_failed/;
const DEFAULT_WORKER_URL = new URL("./validation-worker.mjs", import.meta.url);

let pooled = null;

function workspaceSignature(workspace) {
  // Switching theme options changes the effective workspace without changing
  // the files. Include both owners when the product selects Foundation themes.
  const themes = listTokenThemes(workspace.product, workspace.foundation)
    .filter(({ active }) => active)
    .map(({ owner, id }) => [owner, id]);
  return [
    workspace?.product?.locator ?? "",
    workspace?.product?.revision ?? "",
    workspace?.foundation?.revision ?? "",
    JSON.stringify(themes),
    ...(workspace?.libraries ?? []).map((lib) => lib?.revision ?? ""),
  ].join("\0");
}

function withLoadedBlobs(workspace) {
  const load = (snapshot) => (snapshot?.blobs ? { ...snapshot, blobs: new Map(snapshot.blobs) } : snapshot);
  return {
    ...workspace,
    product: load(workspace.product),
    foundation: load(workspace.foundation),
    ...(workspace.libraries ? { libraries: workspace.libraries.map(load) } : {}),
  };
}

export async function runValidationJobs(workspace, jobs, {
  timeoutMs = 30_000, signal, progress = () => {}, jobsPerWorker = 12,
  workerUrl = DEFAULT_WORKER_URL,
} = {}) {
  const poolable = workerUrl === DEFAULT_WORKER_URL && jobsPerWorker === 12;
  const maxJobs = poolable ? 64 : jobsPerWorker;
  const results = [];
  let worker = poolable ? pooled?.worker : undefined;
  let served = poolable ? (pooled?.served ?? 0) : 0;
  let syncedSig = poolable ? pooled?.sig : undefined;
  let loaded;
  const targetSig = poolable ? workspaceSignature(workspace) : undefined;

  const emit = (event, extra = {}) => progress({
    type: "validation-progress", event, total: jobs.length, completed: results.length, ...extra,
  });
  emit("start");

  const terminate = async () => {
    const current = worker;
    worker = undefined;
    served = 0;
    syncedSig = undefined;
    if (poolable && pooled?.worker === current) pooled = null;
    await current?.terminate();
  };

  const ensureWorker = async () => {
    if (!worker) {
      loaded ??= withLoadedBlobs(workspace);
      worker = new Worker(workerUrl, { workerData: loaded });
      if (poolable) worker.unref();
      served = 0;
      syncedSig = targetSig;
      return;
    }
    if (poolable && syncedSig !== targetSig) {
      loaded ??= withLoadedBlobs(workspace);
      await new Promise((resolve, reject) => {
        const onMsg = () => { worker.off("error", onErr); resolve(); };
        const onErr = (err) => { worker.off("message", onMsg); reject(err); };
        worker.once("message", onMsg);
        worker.once("error", onErr);
        worker.postMessage({ __setWorkspace: true, workspace: loaded });
      });
      syncedSig = targetSig;
    }
  };

  try {
    const runOne = async (job) => {
      await ensureWorker();
      served += 1;
      return new Promise((resolve) => {
        let finished = false;
        const finish = (value) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          worker.off("message", onMessage);
          worker.off("error", onError);
          worker.off("exit", onExit);
          signal?.removeEventListener("abort", onAbort);
          resolve(value);
        };
        const onMessage = (value) => finish(value);
        const onError = (error) => finish({ error: { code: "validation_worker_failed", message: error.message }, restart: true });
        const onExit = (code) => onError(new Error(`Validation worker exited (${code})`));
        const onAbort = () => finish({ interrupted: true, restart: true });
        const timer = setTimeout(() => finish({ error: {
          code: "validation_target_timeout", message: `Target exceeded ${timeoutMs}ms`,
          details: { timeoutMs, target: job.label, selection: job.selection },
        }, restart: true }), timeoutMs);
        worker.once("message", onMessage);
        worker.once("error", onError);
        worker.once("exit", onExit);
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) onAbort();
        else worker.postMessage(job);
      });
    };
    for (const job of jobs) {
      if (signal?.aborted) break;
      emit("target", { target: job.label });
      if (served >= maxJobs) await terminate();
      let result = await runOne(job);
      if (!result.interrupted && RENDERER_FAILURE.test(result.error?.code ?? "")) {
        await terminate();
        emit("retry", { target: job.label, reason: result.error.code });
        result = await runOne(job);
      }
      if (result.restart || RENDERER_FAILURE.test(result.error?.code ?? "")) await terminate();
      if (result.interrupted) break;
      results.push({ job, ...result });
      emit("completed", { target: job.label, status: result.error ? result.error.code : "checked" });
    }
  } finally {
    if (poolable && worker) {
      pooled = { worker, served, sig: syncedSig };
    } else {
      await terminate();
    }
  }
  const remaining = jobs.slice(results.length).map((job) => ({ target: job.label, selection: job.selection }));
  const interrupted = Boolean(signal?.aborted);
  emit(interrupted ? "interrupted" : "finished", { remaining: remaining.length });
  return { results, interrupted, remaining, total: jobs.length };
}
