import assert from "node:assert/strict";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import * as Y from "yjs";
import { AnchoredSlices, type Block } from "../sc04d/anchored-slices";
import { applySliceSteps } from "../sc04d/slice-steps";

const sizes = [
  { size: "small", paragraphs: 6, length: 160 },
  { size: "medium", paragraphs: 32, length: 280 },
  { size: "large", paragraphs: 96, length: 440 },
] as const;
const masked = process.argv.includes("--masked");
const percentile = (samples: number[], p: number) => [...samples].sort((a, b) => a - b)[Math.ceil(p * samples.length) - 1];
const round = (value: number) => Math.round(value * 100) / 100;
const measure = (run: () => void) => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

for (const { size, paragraphs, length } of sizes) {
  const root: Block[] = Array.from({ length: paragraphs }, (_, index) => {
    const id = "block-" + index;
    return { id, type: index && index % 11 === 0 ? "heading" : "paragraph",
      slices: [{ source: id, start: null, end: null }] };
  });
  const text = "Coherence anchors retain the original text when paragraphs move. ไทย 日本語";
  const content = Object.fromEntries(root.map(({ id }) => [id, (text + " ").repeat(25).slice(0, length - 1) + "."]));
  const source = new Y.Doc({ gc: false });
  AnchoredSlices.seed(source, root, content);
  const original = new AnchoredSlices(source);
  let sequence = 0;
  const allocate = () => "benchmark-" + ++sequence;
  const change = (model: AnchoredSlices, edit: (state: EditorState) => Transaction) => {
    const state = EditorState.create({ doc: model.document });
    applySliceSteps(model, edit(state).steps.map(step => step.toJSON()), allocate);
  };
  change(original, state => state.tr.join(length + 2).join(length * 2 + 2));
  if (masked) change(original, state => state.tr.delete(28, 36));
  let entries = 0;
  for (const history of [0, 12, 32]) {
    for (; entries < history; entries++) {
      change(original, state => {
        const spans = original.index().spans;
        const block = spans[entries % spans.length];
        const offset = block.from + 2 + Math.floor(entries / spans.length) * 15;
        const mark = entries % 2 ? state.schema.marks.bold : state.schema.marks.italic;
        return state.tr.addMark(offset, offset + 12, mark.create());
      });
    }
    const update = Y.encodeStateAsUpdate(source);
    const projection: number[] = [], lookup: number[] = [], typing: number[] = [], heap: number[] = [];
    for (let sample = 0; sample < 3; sample++) {
      global.gc?.();
      const heapBefore = process.memoryUsage().heapUsed;
      const doc = new Y.Doc({ gc: false });
      Y.applyUpdate(doc, update);
      const model = new AnchoredSlices(doc);
      projection.push(measure(() => assert.equal(model.document.textContent.length, paragraphs * length - (masked ? 8 : 0))));
      const starts = model.index().spans.filter(span => "slices" in span.block).map(span => span.from + 1);
      lookup.push(measure(() => {
        for (let i = 0; i < 1000; i++) {
          const pos = starts[i % starts.length] + (i * 7) % 65;
          assert.equal(model.editorPosition(model.pointAt(pos, 1)!), pos);
        }
      }));
      global.gc?.();
      heap.push((process.memoryUsage().heapUsed - heapBefore) / 1024 ** 2);
      for (let i = 0; i < 3; i++) {
        typing.push(measure(() => change(model, state => state.tr.insertText("x", 2 + i))));
      }
      model.destroy();
      doc.destroy();
    }
    process.stdout.write(JSON.stringify({ size, units: paragraphs * length, history: history + (masked ? 3 : 2),
      projectionMs: round(percentile(projection, 0.5)), lookup1000Ms: round(percentile(lookup, 0.5)),
      typingP50Ms: round(percentile(typing, 0.5)), typingP95Ms: round(percentile(typing, 0.95)),
      heapMiB: global.gc ? round(percentile(heap, 0.5)) : null, encodedBytes: update.length }) + "\n");
  }
  original.destroy();
  source.destroy();
}
