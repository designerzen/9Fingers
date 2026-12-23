import { colorDistance } from './color';

export const NO_PRIOR = 255;

/**
 * Cleans a label map while keeping it stable over time. Each pixel weighs how
 * well a colour fits against agreement with its neighbours and with the label
 * it carried in the previous frame. `group` keeps subject and scenery apart.
 */
export function smoothLabels(
  labels: Uint8Array,
  rgb: Uint8Array,
  width: number,
  height: number,
  palette: Float32Array,
  prior: Uint8Array | null,
  spatial: number,
  temporal: number,
  group?: (label: number) => number,
) {
  const cost = (p: number, k: number) =>
    colorDistance(
      rgb[3 * p],
      rgb[3 * p + 1],
      rgb[3 * p + 2],
      palette[3 * k],
      palette[3 * k + 1],
      palette[3 * k + 2],
    );
  // Four edge neighbours, then four diagonal ones that count for less.
  const nx = [-1, 1, 0, 0, -1, 1, -1, 1],
    ny = [0, 0, -1, 1, -1, -1, 1, 1];
  const votes = new Float32Array(256);
  const seen: number[] = [];
  let active = new Uint8Array(labels.length).fill(1);
  for (let pass = 0; pass < 4; pass++) {
    const next = new Uint8Array(labels.length);
    let changed = 0;
    for (let y = 0, p = 0; y < height; y++)
      for (let x = 0; x < width; x++, p++) {
        if (!active[p]) continue;
        const now = labels[p],
          held = prior ? prior[p] : NO_PRIOR;
        const inner = x > 0 && y > 0 && x < width - 1 && y < height - 1;
        // Most pixels agree with everything around them.
        if (
          inner &&
          (held === now || held === NO_PRIOR) &&
          labels[p - 1] === now &&
          labels[p + 1] === now &&
          labels[p - width] === now &&
          labels[p + width] === now &&
          labels[p - width - 1] === now &&
          labels[p - width + 1] === now &&
          labels[p + width - 1] === now &&
          labels[p + width + 1] === now
        )
          continue;
        seen.length = 0;
        for (let k = 0; k < 8; k++) {
          const u = x + nx[k],
            v = y + ny[k];
          if (!inner && (u < 0 || v < 0 || u >= width || v >= height)) continue;
          const l = labels[v * width + u];
          if (!votes[l]) seen.push(l);
          votes[l] += k < 4 ? 1 : 0.7;
        }
        if (held !== NO_PRIOR && !votes[held]) seen.push(held);
        let best = now,
          low = cost(p, now) - spatial * votes[now] - (now === held ? temporal : 0);
        for (const l of seen) {
          if (l === now || (group && group(l) !== group(now))) continue;
          const v = cost(p, l) - spatial * votes[l] - (l === held ? temporal : 0);
          if (v < low) {
            low = v;
            best = l;
          }
        }
        for (const l of seen) votes[l] = 0;
        if (best === now) continue;
        labels[p] = best;
        changed++;
        for (let k = 0; k < 8; k++) {
          const u = x + nx[k],
            v = y + ny[k];
          if (u >= 0 && v >= 0 && u < width && v < height) next[v * width + u] = 1;
        }
      }
    if (changed < labels.length / 2000) break;
    active = next;
  }
}

/** Labels 4-connected areas of equal value. */
export function connectedComponents(labels: Uint8Array, width: number) {
  const ids = new Int32Array(labels.length).fill(-1);
  const stack = new Int32Array(labels.length);
  let count = 0;
  for (let start = 0; start < labels.length; start++) {
    if (ids[start] >= 0) continue;
    const l = labels[start];
    let top = 0;
    stack[top++] = start;
    ids[start] = count;
    while (top) {
      const p = stack[--top],
        x = p % width;
      if (x && ids[p - 1] < 0 && labels[p - 1] === l) ids[(stack[top++] = p - 1)] = count;
      if (x < width - 1 && ids[p + 1] < 0 && labels[p + 1] === l) ids[(stack[top++] = p + 1)] = count;
      if (p >= width && ids[p - width] < 0 && labels[p - width] === l)
        ids[(stack[top++] = p - width)] = count;
      if (p + width < ids.length && ids[p + width] < 0 && labels[p + width] === l)
        ids[(stack[top++] = p + width)] = count;
    }
    count++;
  }
  return { ids, count };
}

/**
 * Dissolves regions that cost more to draw than the error they remove. A region
 * joins the neighbour that saves the most outline for the least added error, so
 * a small bright eye survives where a larger patch of faint texture does not.
 *
 * `price` is the squared error one vertex must save, `churn` the error that
 * recolouring one steady pixel amounts to. `scale` adjusts it per label.
 * Regions that carry over from `prior` are cheaper to keep than new ones are to
 * introduce, and recolouring a pixel that held its colour counts as an error.
 * Together these stop borderline regions blinking on and off.
 */
export function mergeRegions(
  labels: Uint8Array,
  source: Uint8Array,
  width: number,
  palette: Float32Array,
  price: number,
  prior: Uint8Array | null = null,
  churn = 0,
  scale: (label: number) => number = () => 1,
  group?: (label: number) => number,
) {
  const { ids, count } = connectedComponents(labels, width);
  if (count < 2 || price <= 0) return;
  const label = new Uint8Array(count),
    sums = new Float64Array(count * 4);
  // How many pixels of each region wore each colour in the previous frame.
  const span = palette.length / 3;
  const worn = new Float64Array(prior ? count * span : 0);
  const links: Map<number, number>[] = Array.from({ length: count }, () => new Map());
  const touch = (a: number, b: number) => {
    links[a].set(b, (links[a].get(b) ?? 0) + 1);
    links[b].set(a, (links[b].get(a) ?? 0) + 1);
  };
  for (let p = 0; p < ids.length; p++) {
    const id = ids[p];
    label[id] = labels[p];
    sums[4 * id] += source[3 * p];
    sums[4 * id + 1] += source[3 * p + 1];
    sums[4 * id + 2] += source[3 * p + 2];
    sums[4 * id + 3]++;
    if (prior && prior[p] < span) worn[id * span + prior[p]]++;
    if ((p + 1) % width && ids[p + 1] !== id) touch(id, ids[p + 1]);
    if (p + width < ids.length && ids[p + width] !== id) touch(id, ids[p + width]);
  }
  const root = Int32Array.from({ length: count }, (_, i) => i);
  const find = (i: number) => {
    while (root[i] !== i) i = root[i] = root[root[i]];
    return i;
  };
  const rise = (id: number, to: number) => {
    const a = 3 * label[id],
      b = 3 * to;
    let v = 0;
    for (let c = 0; c < 3; c++)
      v +=
        sums[4 * id + 3] * (palette[b + c] ** 2 - palette[a + c] ** 2) -
        2 * sums[4 * id + c] * (palette[b + c] - palette[a + c]);
    if (prior) v += churn * (worn[id * span + label[id]] - worn[id * span + to]);
    return v;
  };
  const absorb = (from: number, to: number) => {
    // Merge the smaller neighbour list into the larger one.
    const [keep, drop] = links[from].size > links[to].size ? [from, to] : [to, from];
    label[keep] = label[to];
    root[drop] = keep;
    if (prior) for (let k = 0; k < span; k++) worn[keep * span + k] += worn[drop * span + k];
    for (let c = 0; c < 4; c++) sums[4 * keep + c] += sums[4 * drop + c];
    for (const [other, n] of links[drop]) {
      links[other].delete(drop);
      if (other === keep) continue;
      links[keep].set(other, (links[keep].get(other) ?? 0) + n);
      links[other].set(keep, (links[other].get(keep) ?? 0) + n);
    }
    links[drop].clear();
    return keep;
  };
  let queue = Array.from({ length: count }, (_, i) => i);
  for (let pass = 0; pass < 6; pass++) {
    queue.sort((a, b) => sums[4 * a + 3] - sums[4 * b + 3]);
    let merged = 0;
    for (const start of queue) {
      let id = start;
      if (root[id] !== id) continue;
      // Joining one region can leave it touching others of its own colour.
      for (;;) {
        let into = -1,
          best = 0;
        const stable = !prior ? 1 : worn[id * span + label[id]] > sums[4 * id + 3] * 0.5 ? 0.7 : 1.8;
        const worth = price * scale(label[id]) * stable;
        for (const [other, edge] of links[id]) {
          if (group && sums[4 * id + 3] > 6 && group(label[other]) !== group(label[id])) continue;
          const same = label[other] === label[id];
          const saved = worth * (2 + edge / 4);
          const gain = same ? Infinity : saved - rise(id, label[other]);
          if (gain > best) {
            best = gain;
            into = other;
          }
        }
        if (into < 0) break;
        id = absorb(id, into);
        merged++;
      }
    }
    if (!merged) break;
    queue = queue.filter((i) => root[i] === i);
  }
  for (let p = 0; p < ids.length; p++) labels[p] = label[find(ids[p])];
}
