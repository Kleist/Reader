import { describe, expect, it } from "vitest";
import { type Example, score, train } from "./logistic.ts";

/** Unit-length 4-d "embeddings": topic A points along x, topic B along y, plus noise. */
function embedding(topic: "a" | "b", noise: number): number[] {
  const v = topic === "a" ? [1, noise, 0.1, 0] : [noise, 1, 0, 0.1];
  const length = Math.hypot(...v);
  return v.map((x) => x / length);
}

function examples(): Example[] {
  const out: Example[] = [];
  for (let i = 0; i < 20; i++) {
    const noise = (i % 5) / 10;
    out.push({ embedding: embedding("a", noise), sourceId: 1, liked: true });
    out.push({ embedding: embedding("b", noise), sourceId: 1, liked: false });
  }
  return out;
}

describe("train", () => {
  it("learns which topic is liked", async () => {
    const model = await train(examples());
    expect(score(model, embedding("a", 0.25), 1)).toBeGreaterThan(0);
    expect(score(model, embedding("b", 0.25), 1)).toBeLessThan(0);
  });

  it("learns a source's offset when its articles are all disliked", async () => {
    const data = examples();
    // Source 2: topic A, but always disliked.
    for (let i = 0; i < 10; i++)
      data.push({ embedding: embedding("a", 0.2), sourceId: 2, liked: false });
    const model = await train(data);
    expect(score(model, embedding("a", 0.2), 2)).toBeLessThan(score(model, embedding("a", 0.2), 1));
    expect(model.sourceBias["2"]).toBeLessThan(0);
  });

  it("weighs likes and dislikes equally however lopsided the swipes are", async () => {
    const data = examples();
    const fewLikes = [...data.filter((e) => !e.liked), ...data.filter((e) => e.liked).slice(0, 3)];
    const model = await train(fewLikes);
    expect(score(model, embedding("a", 0), 1)).toBeGreaterThan(0);
  });

  it("is deterministic", async () => {
    expect(await train(examples())).toEqual(await train(examples()));
  });

  it("refuses data with only one kind of swipe", async () => {
    await expect(train(examples().filter((e) => e.liked))).rejects.toThrow(
      "both likes and dislikes",
    );
    await expect(train([])).rejects.toThrow("No examples");
  });
});
