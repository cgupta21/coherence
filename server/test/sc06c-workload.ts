export type Category = "doc" | "note";
export const cohorts = [2, 5, 10] as const;
export const loadPassword = "synthetic-load-workspace";
export const loadUser = (index: number) => "sc06c-writer-" + index;
export const loadId = (kind: Category, writers: number) => "sc06c-" + kind + "-" + writers;
export const loadTitle = (kind: Category, writers: number) => "SC-06C " + (kind === "doc" ? "Document " : "Quick Note ") + writers;
export const prefix = (index: number) => "Writer " + index + " | ";

const prose = [
  "Review the current draft and record the decisions before the next handoff. Compare the expected result with the approved reference and record anything that changes.",
  "The follow-up should cover the owner, due date, and verification. Keep unresolved questions visible for the next meeting and record the evidence behind the final decision.",
  "Check the sequence of updates against the original request. Review changes with the owner and leave enough context for another editor to continue independently.",
  "Capture the outcome and the remaining work in plain language. Record the dependencies, affected sections, and any work that should be checked again before release.",
];

export function seedRows(kind: Category, writers: number) {
  const lanes = Array.from({ length: writers }, (_, index) => prefix(index) + prose[index % prose.length]);
  const sections = kind === "doc" ? (writers === 10 ? 72 : 20) : 7;
  const body = Array.from({ length: sections }, (_, index) =>
    "Section " + (index + 1) + ". " + Array.from({ length: kind === "doc" ? 4 : 2 },
      (_, para) => prose[(index + para) % prose.length]).join(" "));
  return [...lanes, ...body];
}

export const splitOffset = (index: number) => prefix(index).length + 29;
export const emphasis = (index: number) => prose[index % prose.length].split(" ")[0];
