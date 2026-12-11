import * as Y from "yjs";
import { AnchoredSlices } from "../sc04d/anchored-slices";
import { readDocumentSnapshot, type DocumentProjection } from "./read-document";

type Category = DocumentProjection["category"];

export function readMigrationContent(update: Uint8Array, category: Category, format: "legacy-fragment" | "anchored-slices") {
  const probe = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(probe, update);
    if (probe.store.pendingStructs || probe.store.pendingDs) throw new Error("Incomplete Yjs checkpoint");
    if (format === "anchored-slices") {
      if (!AnchoredSlices.hasFormat(probe)) throw new Error("Missing anchored layout");
      const model = new AnchoredSlices(probe);
      try { if (model.layout().rejected.length) throw new Error("Checkpoint contains rejected placements"); }
      finally { model.destroy(); }
    }
    const projection = readDocumentSnapshot(update, category);
    if (projection.format !== format) throw new Error("Checkpoint disagrees with its storage format");
    return projection;
  } finally { probe.destroy(); }
}

export function convertMigrationContent(projection: DocumentProjection, title: string, prefix: string, previous?: Uint8Array) {
  const doc = new Y.Doc({ gc: false });
  try {
    if (previous) Y.applyUpdate(doc, previous);
    else {
      const marker = prefix + ":seed";
      AnchoredSlices.seed(doc, [{ id: marker, type: "paragraph", slices: [{ source: marker, start: null, end: null }] }],
        { [marker]: "" });
    }
    const model = new AnchoredSlices(doc);
    try {
      let sequence = 0;
      model.restoreContent(projection.content, () => prefix + ":" + ++sequence);
      doc.getMap("meta").set("title", title);
      const checkpoint = Y.encodeStateAsUpdate(doc);
      const check = readMigrationContent(checkpoint, projection.category, "anchored-slices");
      if (JSON.stringify(check.content) !== JSON.stringify(projection.content) || check.title !== title) {
        throw new Error("Converted checkpoint changes canonical content");
      }
      return checkpoint;
    } finally { model.destroy(); }
  } finally { doc.destroy(); }
}
