import { exportDocx, exportMarkdownWithMedia, exportPdf, exportTxt, jsonToMarkdown } from "../../../src/lib/export";
import type { DocumentProjection } from "./read-document";

/** Send identical canonical content through the existing application export paths. */
export async function exportDocument(projection: DocumentProjection, format: "txt" | "md" | "docx" | "pdf") {
  const { content, title } = projection;
  const markdown = jsonToMarkdown(content);
  if (format === "txt") exportTxt(title, markdown);
  else if (format === "md") await exportMarkdownWithMedia(title, markdown);
  else if (format === "docx") await exportDocx(title, markdown, content);
  else exportPdf(title, markdown, content);
}
