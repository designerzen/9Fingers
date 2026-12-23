import type { ExtractedFrame, PipelineSettings, ProgressCallback } from './types';
import { GPU_FAILURE } from './segmentation';
import type { StudioOutput, WorkerReply, WorkerRequest } from './worker';

let worker: Worker | null = null;
let lastId = 0;
let cpuOnly = false;

/** Runs the pipeline in a background worker, so the page keeps playing while it works. */
export async function vectorize(...args: Parameters<typeof run>): Promise<StudioOutput> {
  try {
    return await run(...args);
  } catch (error) {
    if (cpuOnly || (error as Error).name !== GPU_FAILURE) throw error;
    console.warn('Retrying on the CPU.', error);
    cpuOnly = true;
    worker?.terminate();
    worker = null;
    return run(...args);
  }
}

function run(
  frames: ExtractedFrame[],
  settings: PipelineSettings,
  onProgress: ProgressCallback,
  signal: AbortSignal,
): Promise<StudioOutput> {
  // One worker for the whole session, so a downloaded AI model stays loaded.
  const target = (worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
  const id = ++lastId;
  const send = (message: WorkerRequest) => target.postMessage(message);
  return new Promise((resolve, reject) => {
    const finish = (settle: () => void) => {
      target.removeEventListener('message', onMessage);
      target.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
      settle();
    };
    const onMessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (data.id !== id) return;
      if (data.type === 'progress') onProgress(data.stage, data.progress, data.detail);
      else if (data.type === 'done') finish(() => resolve(data.output));
      else finish(() => reject(new DOMException(data.message, data.name)));
    };
    const onError = (event: ErrorEvent) => {
      // Start clean next time. A worker that failed to load never recovers.
      target.terminate();
      if (worker === target) worker = null;
      finish(() => reject(new Error(event.message || 'The vector worker stopped unexpectedly')));
    };
    const onAbort = () => {
      send({ type: 'abort', id });
      finish(() => reject(signal.reason));
    };
    if (signal.aborted) return reject(signal.reason);
    target.addEventListener('message', onMessage);
    target.addEventListener('error', onError);
    signal.addEventListener('abort', onAbort);
    send({ type: 'run', id, frames, settings, cpuOnly });
  });
}
