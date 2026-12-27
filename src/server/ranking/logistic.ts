/**
 * Logistic regression over an article's embedding plus a learned offset per
 * source: small, fast to train from scratch on every new swipe, and easy to
 * score inside Postgres (an inner product with pgvector).
 */

export type Example = { embedding: readonly number[]; sourceId: number; liked: boolean };

export type Model = { weights: number[]; bias: number; sourceBias: Record<string, number> };

export type TrainOptions = { epochs?: number; learningRate?: number; l2?: number };

export const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

function dot(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] ?? 0) * (b[i] ?? 0);
  return sum;
}

/** The model's logit for an article: above 0 means more likely liked than not. */
export function score(model: Model, embedding: readonly number[], sourceId: number): number {
  return dot(model.weights, embedding) + model.bias + (model.sourceBias[String(sourceId)] ?? 0);
}

/**
 * Full-batch gradient descent on the class-weighted log loss with L2 on the
 * weights and source offsets. Class weights make likes and dislikes count
 * equally however lopsided the swipes are, so the bias does not just learn
 * "mostly dislike". Deterministic: starts from zero. Yields to the event loop
 * after every epoch, so the server keeps answering requests while it trains.
 */
export async function train(
  examples: readonly Example[],
  options: TrainOptions = {},
): Promise<Model> {
  const { epochs = 200, learningRate = 2, l2 = 1e-3 } = options;
  const first = examples[0];
  if (!first) throw new Error("No examples to train on");
  const dimensions = first.embedding.length;
  const n = examples.length;
  const liked = examples.filter((e) => e.liked).length;
  if (liked === 0 || liked === n) throw new Error("Need both likes and dislikes to train");

  // Flat typed arrays: this loop runs epochs × examples × dimensions times, on the
  // server's only thread, so it must not allocate or bounds-check per element.
  const x = new Float64Array(n * dimensions);
  const y = new Float64Array(n);
  const classWeight = new Float64Array(n);
  const sourceIndex = new Int32Array(n);
  const sourceKeys: string[] = [];
  for (const [row, example] of examples.entries()) {
    x.set(example.embedding, row * dimensions);
    y[row] = example.liked ? 1 : 0;
    classWeight[row] = n / (2 * (example.liked ? liked : n - liked));
    const key = String(example.sourceId);
    let index = sourceKeys.indexOf(key);
    if (index === -1) index = sourceKeys.push(key) - 1;
    sourceIndex[row] = index;
  }

  const weights = new Float64Array(dimensions);
  const sourceBias = new Float64Array(sourceKeys.length);
  let bias = 0;
  const gradWeights = new Float64Array(dimensions);
  const gradSource = new Float64Array(sourceKeys.length);

  for (let epoch = 0; epoch < epochs; epoch++) {
    if (epoch > 0) await new Promise((resolve) => setImmediate(resolve));
    gradWeights.fill(0);
    gradSource.fill(0);
    let gradBias = 0;
    for (let row = 0; row < n; row++) {
      const offset = row * dimensions;
      const s = sourceIndex[row] as number;
      let z = bias + (sourceBias[s] as number);
      for (let i = 0; i < dimensions; i++) z += (weights[i] as number) * (x[offset + i] as number);
      const error = (sigmoid(z) - (y[row] as number)) * (classWeight[row] as number);
      for (let i = 0; i < dimensions; i++) {
        gradWeights[i] = (gradWeights[i] as number) + error * (x[offset + i] as number);
      }
      gradBias += error;
      gradSource[s] = (gradSource[s] as number) + error;
    }
    for (let i = 0; i < dimensions; i++) {
      const w = weights[i] as number;
      weights[i] = w - learningRate * ((gradWeights[i] as number) / n + l2 * w);
    }
    bias -= learningRate * (gradBias / n);
    for (let s = 0; s < sourceKeys.length; s++) {
      const b = sourceBias[s] as number;
      sourceBias[s] = b - learningRate * ((gradSource[s] as number) / n + l2 * b);
    }
  }
  return {
    weights: Array.from(weights),
    bias,
    sourceBias: Object.fromEntries(sourceKeys.map((key, s) => [key, sourceBias[s] as number])),
  };
}
