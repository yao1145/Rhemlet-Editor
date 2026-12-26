import {LocalCompileScheduler,type LocalCompileSchedulerOptions} from '@rhemlet/engine';

/** Optional private analysis. The established SDK scheduler keeps its Worker,
 * local fallback, observer and cancellation semantics for all supported peers. */
type PrivateAnalysisOptions = Omit<LocalCompileSchedulerOptions,'createWorker'>
  & Partial<Pick<LocalCompileSchedulerOptions,'createWorker'>>;

export function createPrivateAnalysis(options:PrivateAnalysisOptions):LocalCompileScheduler {
  return new LocalCompileScheduler({...options, createWorker: ()=>options.createWorker?.() ?? (
    options.backend === 'v2'
      ? new Worker(new URL('./analysis-worker.ts', import.meta.url), {type:'module'})
      : new Worker(new URL('./analysis-v3-worker.ts', import.meta.url), {type:'module'}))});
}
