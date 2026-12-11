import type { Node } from "@tiptap/pm/model";
import { AddMarkStep, AttrStep, RemoveMarkStep, ReplaceAroundStep, ReplaceStep, Step } from "@tiptap/pm/transform";
import { AnchoredSlices, type Atom, type BlockSpan, type Input, type Operation, type TextBlock } from "./anchored-slices";
import { readPMMark } from "../sc04/transactions";

const atoms = new Set(["image", "video", "audio", "attachment", "horizontalRule"]);
const wrappers = new Set(["blockquote", "bulletList", "orderedList", "taskList"]);
const textType = (type: string): type is Extract<TextBlock["type"], "paragraph" | "heading"> =>
  type === "paragraph" || type === "heading";
const textAt = (spans: BlockSpan[], pos: number) =>
  spans.find(span => "slices" in span.block && span.from < pos && span.to > pos);

function gap(spans: BlockSpan[], pos: number) {
  const container = spans.filter(span => "children" in span.block && span.from < pos && span.to > pos).at(-1);
  const siblings = spans.filter(span => span.parent === (container?.id ?? null));
  const right = siblings.find(span => span.from === pos);
  const left = siblings.find(span => span.to === pos);
  if (right) return { before: right.id };
  if (left) return { after: left.id };
  throw new Error("Structural edit requires an exact sibling boundary");
}

function inlineContent(nodes: readonly Node[]): Input[] | null {
  const content: Input[] = [];
  for (const node of nodes) {
    if (node.isText) content.push({ text: node.text!, marks: node.marks.map(mark => mark.toJSON()) });
    else if (node.type.name === "hardBreak" && !node.marks.length) content.push({ hardBreak: true });
    else return null;
  }
  return content;
}

function markup(model: AnchoredSlices, block: BlockSpan, node: Node) {
  const type = node.type.name;
  if (type !== block.block.type) {
    if (!textType(type) && type !== "bulletList" && type !== "orderedList") throw new Error("Unsupported node conversion");
    model.apply([{ kind: "convert", id: block.id, type, attrs: { ...node.attrs } }]);
  } else {
    const old = model.document.nodeAt(block.from)!;
    const patch = Object.fromEntries(Object.entries(node.attrs).filter(([name, value]) => value !== old.attrs[name]));
    if (Object.keys(patch).length) model.apply([{ kind: "attrs", id: block.id, patch }]);
  }
}

type TypingMode = boolean | "offline";
function replace(model: AnchoredSlices, step: ReplaceStep, next: Node, id: () => string, stableTyping: TypingMode) {
  const before = model.document;
  const { spans } = model.index();
  const exact = spans.find(span => span.from === step.from && span.to === step.to);
  const inserted = step.slice.content.content;
  const closed = !step.slice.openStart && !step.slice.openEnd;
  const previousBlock = exact && before.nodeAt(exact.from);
  // Uploading from the trailing empty paragraph gives a closed replacement.
  // Reuse that paragraph and its source so a concurrent edit there survives.
  const mediaBeforeEmpty = closed && exact && previousBlock?.isTextblock && !previousBlock.content.size &&
    inserted.length === 2 && atoms.has(inserted[0].type.name) && inserted[1].eq(previousBlock);
  if (!step.slice.openStart && !step.slice.openEnd && inserted.length === 1 &&
      inserted[0].type.name === "paragraph" && !inserted[0].content.size &&
      ((step.from === 0 && step.to === before.content.size) || (exact && "children" in exact.block))) {
    const removed = exact ? [exact] : spans.filter(span => span.parent === null);
    const source = id();
    model.apply([{ kind: "insertBlock", before: removed[0].id,
      block: { id: id(), type: "paragraph", attrs: { ...inserted[0].attrs }, slices: [{ source, start: null, end: null }] } },
    ...removed.map((span): Operation => ({ kind: "remove", id: span.id }))], { id: source, content: [] });
    return;
  }
  if (exact && !step.slice.openStart && !step.slice.openEnd) {
    if (!inserted.length) { model.apply([{ kind: "remove", id: exact.id }]); return; }
    if (inserted.length === 1 && atoms.has(exact.block.type) && inserted[0].type.name === exact.block.type) {
      markup(model, exact, inserted[0]);
      return;
    }
  }
  const left = textAt(spans, step.from), right = textAt(spans, step.to);
  // TipTap fits a media block plus its trailing paragraph by replacing the
  // closing token of the current text block. Its existing text stays in place.
  const retainedText = left && next.nodeAt(left.from);
  const mediaAfterText = left && retainedText && step.from === left.to - 1 && step.to === left.to &&
    step.slice.openStart === 1 && step.slice.openEnd === 0 && atoms.has(inserted[1]?.type.name ?? "") &&
    before.nodeAt(left.from)?.eq(retainedText);
  if (left && step.from === left.to - 1 && step.slice.openStart === 1 && !step.slice.openEnd) {
    const following = spans.find(span => span.parent === left.parent && span.from === left.to && span.to === step.to);
    const first = before.nodeAt(left.from), second = following && before.nodeAt(following.from);
    const joined = next.nodeAt(left.from);
    if (following && "slices" in following.block && first && second && joined?.sameMarkup(first) &&
        joined.content.eq(first.content.append(second.content))) {
      model.replace([left.id, following.id], first.content.size, 0, "", undefined, stableTyping === "offline");
      return;
    }
  }
  const input = !step.slice.openStart && !step.slice.openEnd ? inlineContent(inserted) : null;
  if (input && left && right && left.parent !== right.parent) {
    const ids = spans.filter(span => "slices" in span.block && span.from >= left.from && span.to <= right.to)
      .map(span => span.id);
    model.replace(ids, step.from - left.from - 1, step.to - right.from - 1, input, true);
    return;
  }
  if (input && left && right && left.parent === right.parent) {
    if (left.id === right.id && step.from === step.to && input.length === 1 && "text" in input[0] &&
        stableTyping !== "offline" && (stableTyping || (step.from > left.from + 1 && step.from < left.to - 1))) {
      model.insert(model.blockPoint(left.id, step.from - left.from - 1, stableTyping ? 1 : 0).at, input[0].text, input[0].marks);
      return;
    }
    const siblings = spans.filter(span => span.parent === left.parent && span.from >= left.from && span.to <= right.to);
    const ids: string[] = [];
    for (const span of siblings) {
      if ("slices" in span.block) ids.push(span.id);
      else model.apply([{ kind: "remove", id: span.id }]);
    }
    model.replace(ids, step.from - left.from - 1, step.to - right.from - 1, input, undefined, stableTyping === "offline");
    return;
  }
  if (left && right && left.parent === right.parent && step.slice.openStart === 1 &&
      step.slice.openEnd === 1 && inserted.length > 1 && inserted.every(node => textType(node.type.name))) {
    const content = inserted.map(node => inlineContent(node.content.content));
    const siblings = spans.filter(span => span.parent === left.parent && span.from >= left.from && span.to <= right.to);
    if (content.every(nodes => nodes !== null) && siblings.every(span => "slices" in span.block)) {
      const offset = step.from - left.from - 1;
      model.replace(siblings.map(span => span.id), offset, step.to - right.from - 1, content.flat());
      let previous = left.id;
      for (const [index, node] of inserted.slice(1).entries()) {
        const type = node.type.name as TextBlock["type"];
        const rightId = id();
        model.apply([{ kind: "split", id: previous, right: rightId, type, attrs: { ...node.attrs },
          ...model.blockPoint(previous, (index ? 0 : offset) + inserted[index].content.size) }]);
        previous = rightId;
      }
      return;
    }
  }
  if (step.from === step.to) {
    const item = spans.filter(span => (span.block.type === "listItem" || span.block.type === "taskItem") &&
      span.from < step.from && span.to > step.from).at(-1);
    const itemChild = item && spans.find(span => span.parent === item.id && span.from === step.from);
    if (item && itemChild && step.slice.openStart > 0 && step.slice.openEnd > 0 &&
        step.slice.content.childCount === 2 && inserted.every(node => node.type.name === item.block.type)) {
      const first = next.nodeAt(item.from)!;
      const second = next.nodeAt(item.from + first.nodeSize);
      model.apply([{ kind: "splitItem", id: item.id, right: id(), before: itemChild.id, attrs: second ? { ...second.attrs } : undefined }]);
      return;
    }
    if (item && left?.parent === item.id && step.slice.openStart >= 2 && step.slice.openEnd >= 2 &&
        inserted.length === 2 && inserted.every(node => node.type.name === item.block.type)) {
      const first = next.nodeAt(item.from);
      const second = first && next.nodeAt(item.from + first.nodeSize);
      const rightNode = second?.firstChild;
      if (second && rightNode && textType(rightNode.type.name)) {
        const rightId = id();
        model.apply([
          { kind: "split", id: left.id, right: rightId, ...model.blockPoint(left.id, step.from - left.from - 1),
            type: rightNode.type.name, attrs: { ...rightNode.attrs } },
          { kind: "splitItem", id: item.id, right: id(), before: rightId, attrs: { ...second.attrs } },
        ]);
        return;
      }
    }
    if (left) {
      const parentStart = left.parent === null ? 0 : spans.find(span => span.id === left.parent)!.from + 1;
      const oldParent = before.resolve(parentStart).parent;
      const newParent = next.resolve(parentStart).parent;
      const firstIndex = before.resolve(left.from).index();
      const count = newParent.childCount - oldParent.childCount;
      const rightNode = count > 0 ? newParent.maybeChild(firstIndex + count) : null;
      const center = Array.from({ length: Math.max(0, count - 1) }, (_, i) => newParent.child(firstIndex + i + 1));
      if (rightNode && textType(rightNode.type.name) && center.every(node => atoms.has(node.type.name))) {
        const rightId = id();
        const ops: Operation[] = [{ kind: "split", id: left.id, right: rightId,
          ...model.blockPoint(left.id, step.from - left.from - 1), type: rightNode.type.name, attrs: { ...rightNode.attrs } }];
        for (const node of center) ops.push({ kind: "insertAtom", before: rightId,
          atom: { id: id(), type: node.type.name as Atom["type"], attrs: { ...node.attrs } } });
        model.apply(ops);
        return;
      }
    }
  }
  if (mediaBeforeEmpty || mediaAfterText || (step.from === step.to && closed && inserted.length)) {
    let at = gap(spans, mediaAfterText ? step.to : step.from);
    const added = mediaBeforeEmpty ? inserted.slice(0, 1) : mediaAfterText ? inserted.slice(1) : inserted;
    for (const node of added) {
      const blockId = id();
      if (atoms.has(node.type.name)) {
        model.apply([{ kind: "insertAtom", ...at, atom: { id: blockId, type: node.type.name as Atom["type"], attrs: { ...node.attrs } } }]);
      } else if (textType(node.type.name) && !node.content.size) {
        const source = id();
        model.apply([{ kind: "insertBlock", ...at, block: { id: blockId, type: node.type.name, attrs: { ...node.attrs },
          slices: [{ source, start: null, end: null }] } }], { id: source, content: [] });
      } else throw new Error("Closed block paste must preserve a known placement");
      if (at.after) at = { after: blockId };
    }
    return;
  }
  if (!step.slice.size) {
    const selected = spans.filter(span => span.from >= step.from && span.to <= step.to);
    const top = selected.filter(span => !selected.some(ancestor => ancestor.id === span.parent));
    if (top[0]?.from === step.from && top.at(-1)?.to === step.to) {
      model.apply(top.map(span => ({ kind: "remove", id: span.id })));
      return;
    }
  }
  throw new Error(`Unsupported anchored replacement at ${step.from}–${step.to} (open ${step.slice.openStart}/${step.slice.openEnd}, ${inserted.map(node => node.type.name).join(",") || "empty"})`);
}

function around(model: AnchoredSlices, step: ReplaceAroundStep, next: Node, id: () => string) {
  const { spans } = model.index();
  const left = textAt(spans, step.from), right = textAt(spans, step.gapFrom);
  const closesRight = right && (step.to === right.to || spans.some(span =>
    "children" in span.block && span.from < right.from && span.to >= right.to && span.to === step.to));
  if (left && right && left.parent !== right.parent && step.gapTo === right.to - 1 && closesRight &&
      step.slice.openStart > 0 && !step.slice.openEnd && step.slice.content.childCount === 1) {
    let node = step.slice.content.firstChild!;
    while (!node.isTextblock && node.childCount === 1) node = node.firstChild!;
    const input = textType(node.type.name) && node.sameMarkup(model.document.nodeAt(left.from)!) &&
      step.insert === node.content.size ? inlineContent(node.content.content) : null;
    if (input) {
      const ids = spans.filter(span => "slices" in span.block && span.from >= left.from && span.to <= right.to).map(span => span.id);
      model.replace(ids, step.from - left.from - 1, step.gapFrom - right.from - 1, input, true);
      return;
    }
  }
  const exact = spans.find(span => span.from === step.from && span.to === step.to);
  if (exact && step.gapFrom === step.from + 1 && step.gapTo === step.to - 1 && step.insert === 1) {
    const updated = next.nodeAt(exact.from);
    if (updated && step.slice.content.childCount === 1 && (updated.type.name === exact.block.type ||
        textType(updated.type.name) || ["orderedList", "bulletList"].includes(updated.type.name))) {
      markup(model, exact, updated);
      return;
    }
  }
  const outer = step.slice.content.firstChild;
  if (outer && wrappers.has(outer.type.name) && !step.slice.openStart && !step.slice.openEnd &&
      step.gapFrom === step.from && step.gapTo === step.to) {
    const first = spans.find(span => span.from === step.gapFrom);
    if (!first) throw new Error("Wrapped placement is missing");
    const selected = spans.filter(span => span.parent === first.parent && span.from >= step.gapFrom && span.to <= step.gapTo);
    if (selected.at(-1)?.to !== step.gapTo) throw new Error("Wrapper requires complete placements");
    model.apply([{ kind: "wrap", id: id(), type: outer.type.name as Extract<Operation, { kind: "wrap" }>["type"],
      siblings: selected.map(block => block.id), attrs: { ...outer.attrs },
      itemIds: outer.type.name === "blockquote" ? undefined : [id()] }]);
    return;
  }
  const container = spans.filter(span => wrappers.has(span.block.type) && span.from < step.gapFrom && span.to > step.gapTo).at(-1);
  if (container) {
    const children = spans.filter(span => span.parent === container.id);
    const selected = children.filter(span => span.from < step.gapTo && span.to > step.gapFrom);
    if (selected.length) {
      let suffixAttrs: TextBlock["attrs"];
      if (container.block.type === "orderedList" && selected.at(-1) !== children.at(-1)) {
        const prefixSize = children[0] === selected[0] ? 0 : selected[0].from - container.from + 1;
        const liftedSize = selected.reduce((size, item) => size + item.to - item.from - 2, 0);
        const suffix = next.nodeAt(container.from + prefixSize + liftedSize);
        if (suffix?.type.name === "orderedList") suffixAttrs = { ...suffix.attrs };
      }
      model.apply([{ kind: "lift", container: container.id, siblings: selected.map(span => span.id), suffix: id(), suffixAttrs }]);
      return;
    }
  }
  throw new Error("Unsupported anchored wrapper edit");
}

/** Runs on a disposable preview or inside the authority's SQL rollback boundary. */
export function applySliceSteps(model: AnchoredSlices, steps: unknown[], id: () => string, stableTyping: TypingMode = false) {
  if (!steps.length || steps.length > 32) throw new Error("Expected a bounded structural batch");
  model.batch(id, () => {
    for (let index = 0; index < steps.length; index++) {
      const before = model.document;
      const step = Step.fromJSON(before.type.schema, steps[index]);
      const result = step.apply(before);
      if (!result.doc || result.failed) throw new Error(result.failed ?? "Invalid step");
      const next = result.doc;
      if (step instanceof ReplaceStep && !step.slice.size && index + 1 < steps.length) {
        const spans = model.index().spans;
        const source = spans.find(span => span.from === step.from && span.to === step.to && atoms.has(span.block.type));
        if (source) {
          const insert = Step.fromJSON(before.type.schema, steps[index + 1]);
          const node = before.nodeAt(source.from);
          if (insert instanceof ReplaceStep && insert.from === insert.to && !insert.slice.openStart &&
              !insert.slice.openEnd && insert.slice.content.childCount === 1 && node?.eq(insert.slice.content.firstChild!)) {
            const target = step.getMap().invert().map(insert.from);
            const placement = gap(spans.filter(span => span.id !== source.id), target);
            const expected = insert.apply(next).doc;
            model.apply([{ kind: "move", id: source.id, ...placement }]);
            if (!expected || !model.document.eq(expected)) throw new Error("Media move changes unrelated content");
            index++;
            continue;
          }
        }
      }
      if (step instanceof ReplaceStep) replace(model, step, next, id, stableTyping);
      else if (step instanceof ReplaceAroundStep) around(model, step, next, id);
      else if (step instanceof AttrStep) {
        const block = model.index().spans.find(span => span.from === step.pos);
        if (!block) throw new Error("Updated placement is missing");
        markup(model, block, next.nodeAt(block.from)!);
      } else if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
        const { name } = readPMMark(step.mark);
        model.mark(step.from, step.to, name, step instanceof AddMarkStep ? { ...step.mark.attrs } : null);
      } else throw new Error("Unsupported anchored editor step");
      if (!model.document.eq(next)) throw new Error("Anchored projection differs from the submitted edit");
    }
  });
}
