import { Mark, mergeAttributes } from "@tiptap/core";
import { normalizeFontSize, parseCssFontSize } from "./fontSize";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    fontSize: {
      setFontSize: (size: number) => ReturnType;
      unsetFontSize: () => ReturnType;
    };
  }
}

/** A normal ProseMirror mark, so sizes sync, undo and persist with the text. */
export const FontSize = Mark.create({
  name: "fontSize",
  addAttributes() {
    return { size: { default: null, rendered: false } };
  },
  parseHTML() {
    return [{ tag: "span[style]", getAttrs: (element) => {
      const size = parseCssFontSize(element.style.fontSize);
      return size === null ? false : { size };
    } }];
  },
  renderHTML({ mark, HTMLAttributes }) {
    const size = normalizeFontSize(mark.attrs.size);
    return ["span", mergeAttributes(HTMLAttributes, size === null ? {} : { style: `font-size: ${size}px` }), 0];
  },
  addCommands() {
    return {
      setFontSize: (size) => ({ commands }) => {
        const value = normalizeFontSize(size);
        return value !== null && commands.setMark(this.name, { size: value });
      },
      unsetFontSize: () => ({ commands }) => commands.unsetMark(this.name),
    };
  },
});
