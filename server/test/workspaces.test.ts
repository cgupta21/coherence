import { describe, expect, test } from "bun:test";
import { handleApi } from "../src/api";
import { createToken } from "../src/auth";
import { db, now, uid } from "../src/db";

async function newUser() {
  const id = uid();
  await db.run("INSERT INTO users (id, name, email, created_at) VALUES ($1, $2, $3, $4)", [id, "Workspace owner", `${id}@workspace-test.dev`, now()]);
  return { id, token: createToken(id, 0) };
}

async function request<T = { id: string; name: string; documentsUnassigned: boolean }>(path: string, token?: string, method = "GET", body?: unknown) {
  const url = new URL(`http://localhost:4000${path}`);
  const response = await handleApi(new Request(url.toString(), {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), url);
  return { status: response.status, data: await response.json() as T };
}

async function createWorkspace(token: string, name: string) {
  const result = await request<{ workspace: { id: string; name: string } }>("/api/workspaces", token, "POST", { name });
  expect(result.status).toBe(200);
  return result.data.workspace;
}

async function createDoc(ownerId: string, workspace: string, deletedAt: number | null = null) {
  const id = uid();
  await db.run(
    "INSERT INTO documents (id, owner_id, title, workspace, content_text, created_at, updated_at, deleted_at) VALUES ($1, $2, 'Keep me', $3, 'Preserved content', $4, $4, $5)",
    [id, ownerId, workspace, now(), deletedAt],
  );
  return id;
}

interface Renamed { workspace: { id: string; name: string; color: string }; previousName: string; documentsMoved: boolean }

describe("Workspace renaming", () => {
  test("renames the folder and its documents and trash without changing collaborator access or other owners", async () => {
    const owner = await newUser();
    const collaborator = await newUser();
    const workspace = await createWorkspace(owner.token, "Work");
    const live = await createDoc(owner.id, "Work");
    const deletedAt = now();
    const trashed = await createDoc(owner.id, "Work", deletedAt);
    const others = await createDoc(collaborator.id, "Work");
    await db.run("INSERT INTO document_collaborators (doc_id, user_id, role, created_at) VALUES ($1, $2, 'editor', $3)", [live, collaborator.id, now()]);
    const before = await db.get("SELECT color FROM workspaces WHERE id = $1", [workspace.id]);
    const renamed = await request<Renamed>(`/api/workspaces/${workspace.id}`, owner.token, "PATCH", { name: "  Project team  " });
    expect(renamed.status).toBe(200);
    expect(renamed.data).toEqual({ workspace: { id: workspace.id, name: "Project team", color: before.color }, previousName: "Work", documentsMoved: true });
    expect(await db.get<{ workspace: string; content_text: string; deleted_at: number | null }>("SELECT workspace, content_text, deleted_at FROM documents WHERE id = $1", [live])).toEqual({ workspace: "Project team", content_text: "Preserved content", deleted_at: null });
    expect(await db.get<{ workspace: string; deleted_at: number | null }>("SELECT workspace, deleted_at FROM documents WHERE id = $1", [trashed])).toEqual({ workspace: "Project team", deleted_at: deletedAt });
    expect((await db.get("SELECT workspace FROM documents WHERE id = $1", [others])).workspace).toBe("Work");
    expect((await request(`/api/docs/${live}`, collaborator.token)).status).toBe(200);
    expect((await request<{ workspaces: { name: string }[] }>("/api/workspaces", owner.token)).data.workspaces[0].name).toBe("Project team");
  });

  test("rejects invalid names, unauthorized changes and name collisions without changing documents", async () => {
    const owner = await newUser();
    const stranger = await newUser();
    const workspace = await createWorkspace(owner.token, "Private");
    await createWorkspace(owner.token, "Existing");
    const document = await createDoc(owner.id, "Private");
    const path = `/api/workspaces/${workspace.id}`;
    expect((await request(path, undefined, "PATCH", { name: "New" })).status).toBe(401);
    expect((await request(path, stranger.token, "PATCH", { name: "New" })).status).toBe(404);
    expect((await request(`/api/workspaces/${uid()}`, owner.token, "PATCH", { name: "New" })).status).toBe(404);
    for (const name of ["", "   ", "x".repeat(61)]) expect((await request(path, owner.token, "PATCH", { name })).status).toBe(400);
    expect((await request(path, owner.token, "PATCH", { name: "Existing" })).status).toBe(409);
    expect((await request<Renamed>(path, owner.token, "PATCH", { name: "Private" })).data.documentsMoved).toBe(false);
    expect((await db.get("SELECT name FROM workspaces WHERE id = $1", [workspace.id])).name).toBe("Private");
    expect((await db.get("SELECT workspace FROM documents WHERE id = $1", [document])).workspace).toBe("Private");
  });

  test("duplicate old names keep their documents and another owner's names do not conflict", async () => {
    const owner = await newUser();
    const otherOwner = await newUser();
    const first = await createWorkspace(owner.token, "Duplicate");
    await createWorkspace(owner.token, "Duplicate");
    await createWorkspace(otherOwner.token, "Renamed");
    const document = await createDoc(owner.id, "Duplicate");
    const renamed = await request<Renamed>(`/api/workspaces/${first.id}`, owner.token, "PATCH", { name: "Renamed" });
    expect(renamed.status).toBe(200);
    expect(renamed.data.documentsMoved).toBe(false);
    expect((await db.get("SELECT workspace FROM documents WHERE id = $1", [document])).workspace).toBe("Duplicate");
  });
});

describe("Welcome document cover", () => {
  test("new accounts start without the mountain cover and old defaults are hidden while custom covers remain", async () => {
    const signup = await request<{ user: { id: string } }>("/api/auth/signup", undefined, "POST", { name: "New owner", email: `${uid()}@welcome-test.dev`, password: "password123" });
    expect(signup.status).toBe(200);
    const id = signup.data.user.id;
    const seeded = await db.get("SELECT id, cover_image FROM documents WHERE owner_id = $1", [id]);
    expect(seeded.cover_image).toBeNull();
    const token = createToken(id, 0);
    await db.run("UPDATE documents SET cover_image = '/image_20261007_225227.jpg' WHERE id = $1", [seeded.id]);
    expect((await request<{ doc: { coverImage?: string } }>(`/api/docs/${seeded.id}`, token)).data.doc.coverImage).toBeUndefined();
    await db.run("UPDATE documents SET cover_image = 'https://example.com/custom-cover.png' WHERE id = $1", [seeded.id]);
    expect((await request<{ doc: { coverImage?: string } }>(`/api/docs/${seeded.id}`, token)).data.doc.coverImage).toBe("https://example.com/custom-cover.png");
  });
});

describe("Workspace deletion", () => {
  test("removes the folder while preserving documents, trash, and collaborator access", async () => {
    const owner = await newUser();
    const collaborator = await newUser();
    const workspace = await createWorkspace(owner.token, "Work");
    const live = await createDoc(owner.id, "Work");
    const deletedAt = now();
    const trashed = await createDoc(owner.id, "Work", deletedAt);
    const otherFolder = await createDoc(owner.id, "Other");
    const otherOwnersDoc = await createDoc(collaborator.id, "Work");
    await db.run("INSERT INTO document_collaborators (doc_id, user_id, role, created_at) VALUES ($1, $2, 'editor', $3)", [live, collaborator.id, now()]);

    const result = await request(`/api/workspaces/${workspace.id}`, owner.token, "DELETE");
    expect(result.status).toBe(200);
    expect(result.data).toEqual({ id: workspace.id, name: "Work", documentsUnassigned: true });
    expect(await db.get("SELECT id FROM workspaces WHERE id = $1", [workspace.id])).toBeNull();
    expect(await db.get<{ workspace: string; content_text: string; deleted_at: number | null }>("SELECT workspace, content_text, deleted_at FROM documents WHERE id = $1", [live])).toEqual({ workspace: "", content_text: "Preserved content", deleted_at: null });
    expect(await db.get<{ workspace: string; deleted_at: number | null }>("SELECT workspace, deleted_at FROM documents WHERE id = $1", [trashed])).toEqual({ workspace: "", deleted_at: deletedAt });
    expect((await db.get("SELECT workspace FROM documents WHERE id = $1", [otherFolder])).workspace).toBe("Other");
    expect((await db.get("SELECT workspace FROM documents WHERE id = $1", [otherOwnersDoc])).workspace).toBe("Work");
    expect((await request(`/api/docs/${live}`, collaborator.token)).status).toBe(200);
    expect((await request(`/api/workspaces/${workspace.id}`, owner.token, "DELETE")).status).toBe(404);
  });

  test("rejects unauthenticated and other-owner deletions without changing data", async () => {
    const owner = await newUser();
    const stranger = await newUser();
    const workspace = await createWorkspace(owner.token, "Private");
    const document = await createDoc(owner.id, "Private");
    expect((await request(`/api/workspaces/${workspace.id}`, undefined, "DELETE")).status).toBe(401);
    expect((await request(`/api/workspaces/${workspace.id}`, stranger.token, "DELETE")).status).toBe(404);
    expect((await request(`/api/workspaces/${uid()}`, owner.token, "DELETE")).status).toBe(404);
    expect(await db.get<{ id: string }>("SELECT id FROM workspaces WHERE id = $1", [workspace.id])).toEqual({ id: workspace.id });
    expect((await db.get("SELECT workspace FROM documents WHERE id = $1", [document])).workspace).toBe("Private");
  });

  test("keeps assignments for duplicate folder names until the last folder is removed", async () => {
    const owner = await newUser();
    const first = await createWorkspace(owner.token, "Duplicate");
    const second = await createWorkspace(owner.token, "Duplicate");
    const document = await createDoc(owner.id, "Duplicate");
    const firstDeletion = await request(`/api/workspaces/${first.id}`, owner.token, "DELETE");
    expect(firstDeletion.status).toBe(200);
    expect(firstDeletion.data.documentsUnassigned).toBe(false);
    expect((await db.get("SELECT workspace FROM documents WHERE id = $1", [document])).workspace).toBe("Duplicate");
    expect((await request(`/api/workspaces/${second.id}`, owner.token, "DELETE")).data.documentsUnassigned).toBe(true);
    expect((await db.get("SELECT workspace FROM documents WHERE id = $1", [document])).workspace).toBe("");
  });
});
