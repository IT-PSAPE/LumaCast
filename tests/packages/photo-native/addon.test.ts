import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { flattenRecipe, neutralRecipe } from "@lumacast/photo-model";

// The addon's own dealings with JavaScript: threads, references and endings. A
// mistake there ends the process, so every test runs in one of its own.

const addon = createRequire(import.meta.url).resolve("../../../packages/photo-native/index.js");
const shared = `
  const native = require(${JSON.stringify(addon)});
  const recipe = ${JSON.stringify(flattenRecipe(neutralRecipe()))};
  const curve = new Float32Array(256).fill(0.5);
  const open = (width, height, channels = 3) => native.openPixels({ data: new Uint8Array(36), width, height, channels, sixteenBit: false,
    curves: [curve, curve, curve], matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], fullWidth: width, fullHeight: height }, "interactive");
`;
const run = async (script: string) => (await promisify(execFile)(process.execPath, ["-e", shared + script], { timeout: 30_000 })).stdout.trim();

it("hands thousands of small pictures over between its threads and JavaScript", async () => {
  // Work this short often ends on both sides at once, which is when a reference dropped on the wrong thread does its harm.
  const out = await run(`
    const until = Date.now() + 3000, order = ["visible", "background", "interactive"];
    (async () => {
      const { handle } = await open(4, 3);
      await Promise.all(Array.from({ length: 32 }, async (_, i) => {
        while (Date.now() < until) {
          const { data } = await native.render(handle, recipe, { maxEdge: 1 }, order[i % 3]);
          if (data.length !== 4) throw new Error("a wrong picture");
        }
      }));
      console.log("whole");
    })();`);
  expect(out).toBe("whole");
}, 40_000);

it("answers with an error when work fails that holds JavaScript's memory", async () => {
  // Past the size check by overflow, then more pixels than any memory holds.
  const out = await run(`
    (async () => {
      let failed = 0;
      for (let round = 0; round < 200; round++)
        await Promise.all(Array.from({ length: 16 }, () => open(2 ** 30, 2 ** 30, 16).catch((error) => { if (error instanceof Error) failed++; })));
      console.log(failed);
    })();`);
  expect(out).toBe("3200");
}, 40_000);

it("lets a thread end, and the process, while work is under way", async () => {
  const out = await run(`
    const { Worker } = require("node:worker_threads");
    const inside = ${JSON.stringify(shared)} + \`open(4, 3).then(({ handle }) => {
      const next = () => native.render(handle, recipe, { maxEdge: 1 }, "visible").then(next);
      for (let i = 0; i < 8; i++) next();
      setTimeout(() => process.exit(0), 20);
    });\`;
    (async () => {
      let ended = 0;
      for (let i = 0; i < 20; i++) await new Promise((done) => new Worker(inside, { eval: true }).on("error", done).on("exit", (code) => { ended += code === 0; done(); }));
      const { handle } = await open(4, 3);
      for (let i = 0; i < 1000; i++) native.render(handle, recipe, {}, "background");
      console.log(ended);
      process.exit(0);
    })();`);
  expect(out).toBe("20");
}, 40_000);
