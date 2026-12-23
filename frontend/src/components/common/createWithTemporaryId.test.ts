import { describe, expect, it, vi } from "vitest";
import { createWithTemporaryId, EntityIdTakenError } from "./createWithTemporaryId";

const exists = (id: string) => new Error(`Error: [entity-exists] ID「${id}」の画面は、すでにあります`);

describe("createWithTemporaryId (#1763)", () => {
  it("断られなければ、その ID で作る", async () => {
    const create = vi.fn(async (id: string) => id.toUpperCase());
    await expect(createWithTemporaryId({ id: "screen-001", kind: "screen", renumber: true, existingIds: async () => [], create })).resolves.toEqual({ id: "screen-001", result: "SCREEN-001" });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("仮の ID が先に使われていたら、サーバにある ID から次の番号で作り直す (先の人の設計は触らない)", async () => {
    const server = new Set(["screen-001"]);
    const create = vi.fn(async (id: string) => { if (server.has(id)) throw exists(id); server.add(id); return id; });
    const got = await createWithTemporaryId({ id: "screen-001", kind: "screen", renumber: true, existingIds: async () => [...server], create });
    expect(got.id).toBe("screen-002");
    expect(create.mock.calls.map((c) => c[0])).toEqual(["screen-001", "screen-002"]);
  });

  it("読み直した一覧にまだ載っていない (作っている途中の) ID も、飛ばして次へ", async () => {
    const taken = new Set(["flow-001", "flow-002"]);
    const create = vi.fn(async (id: string) => { if (taken.has(id)) throw exists(id); return id; });
    const got = await createWithTemporaryId({ id: "flow-001", kind: "processFlow", renumber: true, existingIds: async () => [], create });
    expect(got.id).toBe("flow-003");
  });

  it("利用者が打った ID なら、作り直さずに EntityIdTakenError で知らせる (仮の ID の形を打った場合も、勝手に変えない)", async () => {
    const create = vi.fn(async (id: string) => { throw exists(id); });
    await expect(createWithTemporaryId({ id: "equipment-loan", kind: "screen", renumber: true, existingIds: async () => [], create })).rejects.toBeInstanceOf(EntityIdTakenError);
    await expect(createWithTemporaryId({ id: "screen-005", kind: "screen", renumber: false, existingIds: async () => [], create })).rejects.toThrow("ほかの人が先に作っています");
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("ほかの失敗は、そのまま投げる", async () => {
    await expect(createWithTemporaryId({ id: "screen-001", kind: "screen", renumber: true, existingIds: async () => [], create: async () => { throw new Error("接続できません"); } })).rejects.toThrow("接続できません");
  });
});
