import { describe, expect, it } from "vitest";
import { createTask, type TaskStore } from "./mock-tasks-api";
import type { TaskPayload } from "./types";

function memoryStore(): TaskStore & { size: () => number } {
  const map = new Map<string, string>();
  return {
    findByKey: (key) => map.get(key) ?? null,
    insert: (key, id) => void map.set(key, id),
    size: () => map.size,
  };
}

const task: TaskPayload = { title: "Triage #1", description: "", dueInDays: 2, priority: "normal", link: "https://github.com/" };

describe("mock task API", () => {
  it("creates a task when it doesn't fail", () => {
    const store = memoryStore();
    const res = createTask(store, task, "evt_1", 0, 0);
    expect(res.statusCode).toBe(201);
    expect(store.size()).toBe(1);
  });

  it("is idempotent: the same key never creates a second task", () => {
    const store = memoryStore();
    const first = createTask(store, task, "evt_1", 0, 0);
    const second = createTask(store, task, "evt_1", 0, 0);
    expect(second).toEqual({ statusCode: 200, taskId: first.taskId, error: null });
    expect(store.size()).toBe(1);
  });

  it("fails during an outage or rate-limit storm, even for a task that exists", () => {
    const store = memoryStore();
    createTask(store, task, "evt_1", 0, 0);
    expect(createTask(store, task, "evt_1", 0, 0, Math.random, "outage").statusCode).toBe(503);
    expect(createTask(store, task, "evt_1", 0, 0, Math.random, "ratelimit").statusCode).toBe(429);
    expect(store.size()).toBe(1);
  });

  it("fails at the configured rate without creating anything", () => {
    const store = memoryStore();
    const res = createTask(store, task, "evt_1", 1, 0, () => 0);
    expect(res.taskId).toBeNull();
    expect(res.statusCode).toBe(429);
    expect(store.size()).toBe(0);
  });

  it("rejects an empty title with a 400", () => {
    expect(createTask(memoryStore(), { ...task, title: " " }, "evt_1", 0, 0).statusCode).toBe(400);
  });
});
