import { completeLocalSource, type LocalCompileOptions } from '@rhemlet/engine/authoring';

type CompletionItems = import('../contracts/authoring').AuthorCompletion[];
export interface CompletionRequest { id: number; source: string; offset: number; options?: LocalCompileOptions }
export interface CompletionResponse { id: number; items?: CompletionItems }
interface Job { request: CompletionRequest; owner: object; cancelled: boolean; fallback(): void; resolve(items: CompletionItems): void }

// Whole-document authoring queries can exceed a frame on longer documents.
export const completionWorkerThreshold = 16_000;

export function createCompletionQuery(
  makeWorker = () => new Worker(new URL('./completion-worker.ts', import.meta.url), { type: 'module' }),
) {
  let worker: Worker | undefined, unavailable = false, nextId = 0;
  let active: Job | undefined, pending: Job | undefined;

  const cancelJob = (job: Job | undefined, owner?: object) => {
    if (!job || (owner && job.owner !== owner)) return false;
    job.cancelled = true;
    job.resolve([]);
    return true;
  };

  function postNext() {
    if (active || !pending) return;
    const job = pending;
    pending = undefined;
    if (!worker) return job.fallback();
    active = job;
    try { worker.postMessage(job.request); }
    catch { active = undefined; job.fallback(); }
  }

  function finishActive(onJob: (job: Job) => void, matches?: (job: Job) => boolean) {
    const job = active;
    if (matches && (!job || !matches(job))) return;
    active = undefined;
    if (job && !job.cancelled) onJob(job);
    postNext();
  }

  function stopWorker() {
    if (!worker) return;
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    worker.terminate();
    worker = undefined;
  }

  function ensureWorker() {
    if (unavailable || worker) return worker;
    try { worker = makeWorker(); }
    catch { unavailable = true; return; }
    const current = worker;
    worker.onmessage = ({ data }: MessageEvent<CompletionResponse>) => {
      if (current === worker) finishActive((job) => (data.items ? job.resolve(data.items) : job.fallback()), (job) => data?.id === job.request.id);
    };
    worker.onerror = worker.onmessageerror = () => {
      if (current !== worker) return;
      unavailable = true;
      stopWorker();
      finishActive((job) => job.fallback());
    };
    return worker;
  }

  const cancel = (owner?: object) => {
    cancelJob(active, owner);
    if (cancelJob(pending, owner)) pending = undefined;
  };

  return {
    run(source: string, offset: number, options?: LocalCompileOptions, owner: object = {}): CompletionItems | Promise<CompletionItems> {
      cancel();
      const sync = () => completeLocalSource(source, offset, options, { includeFunctions: true });
      if (source.length < completionWorkerThreshold || !ensureWorker()) return sync();
      return new Promise((resolve, reject) => {
        pending = {
          request: { id: ++nextId, source, offset, options: options && { ...options, observer: undefined } },
          owner, cancelled: false, resolve,
          fallback() { try { resolve(sync()); } catch (error) { reject(error); } },
        };
        postNext();
      });
    },
    cancel,
    destroy() { cancel(); active = undefined; stopWorker(); },
  };
}
