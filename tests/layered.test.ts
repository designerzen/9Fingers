import { expect, it, vi } from 'vitest';
import { SCENERY_COLORS, segmentFrames } from '../src/engine/segmentation';
import { clip, settings } from './helpers';

vi.mock('@huggingface/transformers', () => ({
  RawImage: class {
    rgb() {}
  },
  AutoProcessor: { from_pretrained: async () => async () => ({ pixel_values: null }) },
  AutoModel: {
    from_pretrained: async () => async () => ({
      output: {
        dims: [1, 1, 16, 16],
        to: () => ({ data: Float32Array.from({ length: 256 }, (_, p) => Number(p % 16 < 8)) }),
      },
    }),
  },
}));

it('keeps the masked subject and scenery in independent palette ranges', async () => {
  const { frames, scenes, group } = await segmentFrames(
    clip(16, 16, (x) => (x < 8 ? [255, 0, 0] : [0, 0, 255])),
    settings(16, 16, { engine: 'layered', segmentation: 'ai-webgpu', preBlur: 0 }),
  );
  const { labels } = frames[0];
  const [{ palette }] = scenes;
  expect(labels[2]).toBeGreaterThanOrEqual(SCENERY_COLORS);
  expect(labels[12]).toBeLessThan(SCENERY_COLORS);
  expect(group?.(labels[2])).not.toBe(group?.(labels[12]));
  expect(palette[labels[2]]).toBe('#ff0000');
  expect(palette[labels[12]]).toBe('#0000ff');
});
