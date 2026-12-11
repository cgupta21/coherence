import { request } from "@/lib/api";
import type { Fence } from "../../../test/prototypes/sc05b/command-client";

const route = (id: string) => "/api/docs/" + encodeURIComponent(id) + "/authority";
export type Generation = {
  generation: string;
  revision: number;
  sealed_at: number | null;
  reason: "capacity" | "owner" | "restore" | "trash" | null;
};
export const anchoredApi = {
  migrate: (id: string, requestId: string) => request<Fence>(route(id) + "/migrate", "POST", { requestId }),
  metadata: (id: string, value: { title?: string; tags?: string[] }) =>
    request<{ title: string; tags: string[] }>(route(id) + "/metadata", "PATCH", value),
  history: (id: string, offset = 0) =>
    request<{ generations: Generation[]; nextOffset: number | null; usage: { checkpointBytes: number; retainedBytes: number };
      checkpointBytes: number; retainedBytes: number }>(route(id) + "/history?offset=" + offset),
  capture: (id: string, name: string) => request<{ id: string }>(route(id) + "/snapshots", "POST", { name }),
  restore: (id: string, kind: "history" | "snapshots", target: string, base: Fence) =>
    request<Fence & { backupId: string }>(route(id) + "/" + kind + "/" + encodeURIComponent(target) + "/restore",
      "POST", { base, revokeOutstanding: true }),
  preview: (id: string, kind: "history" | "snapshots", target: string) =>
    request<{ title: string; summary: { text: string } }>(
      (kind === "history" ? route(id) + "/history/" : "/api/docs/" + encodeURIComponent(id) + "/snapshots/") + encodeURIComponent(target)),
};
