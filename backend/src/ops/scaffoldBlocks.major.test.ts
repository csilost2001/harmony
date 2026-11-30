import { describe, it, expect } from "vitest";
import { dbMajorOf, dbMajorChange } from "./scaffoldBlocks.js";

describe("DB のメジャー版 (#1592)", () => {
  it("PostgreSQL は先頭の数字、MySQL / MariaDB は先頭の 2 つ", () => {
    expect(dbMajorOf("postgresql", "16.4-bookworm")).toBe("16");
    expect(dbMajorOf("postgresql", "16-alpine")).toBe("16");
    expect(dbMajorOf("mysql", "8.4")).toBe("8.4");
    expect(dbMajorOf("mysql", "8")).toBe("8");
  });

  const TPL = "services:\n  db:\n    image: mysql:__DB_VERSION__\n";
  it("MySQL の 8.0 → 8.4 は別の系列として知らせ、同じ系列・版の無い DB では知らせない", () => {
    expect(dbMajorChange("compose.yml", TPL, "services:\n  db:\n    image: mysql:8.0\n", { db: "mysql", orm: "prisma", dbVersion: "8.4" })).toEqual({ from: "8.0", to: "8.4" });
    expect(dbMajorChange("compose.yml", TPL, "services:\n  db:\n    image: mysql:8.4\n", { db: "mysql", orm: "prisma", dbVersion: "8.4" })).toBeNull();
    expect(dbMajorChange("compose.yml", TPL, "services:\n  db:\n    image: mysql:8.0\n", { db: "sqlite", orm: "prisma" })).toBeNull();
    // mysql:8 は 8.x の最新を指すタグなので、8 → 8.4 は同じ系列
    expect(dbMajorChange("compose.yml", TPL, "services:\n  db:\n    image: mysql:8\n", { db: "mysql", orm: "prisma", dbVersion: "8.4" })).toBeNull();
    // image の行が無い (利用者が DB サービスを消した) アプリでは、分からないので知らせない
    expect(dbMajorChange("compose.yml", TPL, "services: {}\n", { db: "mysql", orm: "prisma", dbVersion: "8.4" })).toBeNull();
  });
});
