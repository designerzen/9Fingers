import { expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/engine/palettes';
import { segmentFrames } from '../src/engine/segmentation';

vi.mock('@huggingface/transformers', () => ({
  RawImage: class {},
  pipeline: async () => async () => ({
    width: 16, height: 16, channels: 1,
    data: Uint8Array.from({ length: 256 }, (_, p) => p % 16 < 8 ? 255 : 0),
  }),
}));

it('keeps the masked subject and scenery in independent palette ranges', async () => {
  const data = new Uint8ClampedArray(16 * 16 * 4);
  for (let p = 0; p < 256; p++) {
    data.set(p % 16 < 8 ? [255, 0, 0, 255] : [0, 0, 255, 255], p * 4);
  }
  const imageData = { width: 16, height: 16, data } as ImageData;
  const { frames, sourcePalette } = await segmentFrames([{ index: 0, time: 0, imageData }], {
    ...DEFAULT_SETTINGS, width: 16, height: 16, engine: 'layered', segmentation: 'ai-webgpu', preBlur: 0,
  });
  expect(sourcePalette).toHaveLength(16);
  const { labels } = frames[0];
  expect(labels[2]).toBeGreaterThanOrEqual(6);
  expect(labels[12]).toBeLessThan(6);
  expect(sourcePalette[labels[2]]).toBe('#ff0000');
  expect(sourcePalette[labels[12]]).toBe('#0000ff');
});
