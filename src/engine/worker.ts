import { runVectorPipeline, type PipelineOutput } from './pipeline';
import { aiRuntime } from './segmentation';
import type { ExtractedFrame, PipelineSettings } from './types';

/** What the studio needs back. Label maps are for the mask view. */
export type StudioOutput = Omit<PipelineOutput, 'segmented'> & {
  masks: { width: number; height: number; labels: Uint8Array }[];
};
export type WorkerRequest =
  | { type: 'run'; id: number; frames: ExtractedFrame[]; settings: PipelineSettings; cpuOnly: boolean }
  | { type: 'abort'; id: number };
export type WorkerReply =
  | { type: 'progress'; id: number; stage: string; progress: number; detail?: string }
  | { type: 'done'; id: number; output: StudioOutput }
  | { type: 'failed'; id: number; name: string; message: string };

const scope = self as unknown as {
  onmessage: (event: MessageEvent<WorkerRequest>) => void;
  postMessage(reply: WorkerReply): void;
};
const running = new Map<number, AbortController>();

scope.onmessage = async ({ data }) => {
  if (data.type === 'abort') {
    running.get(data.id)?.abort();
    return;
  }
  const { id, frames, settings, cpuOnly } = data;
  aiRuntime.cpuOnly = cpuOnly;
  const controller = new AbortController();
  running.set(id, controller);
  try {
    const { segmented, ...rest } = await runVectorPipeline(
      frames,
      settings,
      (stage, progress, detail) => scope.postMessage({ type: 'progress', id, stage, progress, detail }),
      controller.signal,
    );
    const masks = segmented.map(({ width, height, labels }) => ({ width, height, labels }));
    scope.postMessage({ type: 'done', id, output: { ...rest, masks } });
  } catch (error) {
    const { name, message } = error instanceof Error ? error : new Error(String(error));
    scope.postMessage({ type: 'failed', id, name, message });
  } finally {
    running.delete(id);
  }
};
