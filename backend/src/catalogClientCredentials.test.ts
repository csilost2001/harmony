/** 外部システムの認証の client credentials の欄 (#1631) が、v3 のスキーマ ($defs/ExternalAuth) で正しい形・誤った形になること */
import { describe, expect, it } from "vitest";
import { validateCatalogEntry } from "./catalogStore.js";

const system = (auth: Record<string, unknown>) => ({ name: "Runner", baseUrl: "https://runner.example", auth });

describe("ExternalAuth の client credentials の欄 (#1631)", () => {
  it("oauth2 で tokenUrl・audience・scope・clientIdRef・clientSecretRef を書ける (どれも任意)", async () => {
    expect(await validateCatalogEntry("externalSystems", "runner", system({ kind: "oauth2", tokenUrl: "https://auth.example/oauth2/token", audience: "https://runner.example", scope: "runner:invoke", clientIdRef: "@secret.runnerClientId", clientSecretRef: "@secret.runnerClientSecret" }))).toEqual([]);
    expect(await validateCatalogEntry("externalSystems", "runner", system({ kind: "oauth2", tokenUrl: "https://auth.example/token" }))).toEqual([]);
    expect(await validateCatalogEntry("externalSystems", "runner", system({ kind: "apiKey", tokenRef: "@secret.k", headerName: "X-Api-Key" }))).toEqual([]);
  });

  it("空の文字・文字でない値・知らない欄は誤り", async () => {
    expect((await validateCatalogEntry("externalSystems", "runner", system({ kind: "oauth2", tokenUrl: "" }))).length).toBeGreaterThan(0);
    expect((await validateCatalogEntry("externalSystems", "runner", system({ kind: "oauth2", scope: ["a", "b"] }))).length).toBeGreaterThan(0);
    expect((await validateCatalogEntry("externalSystems", "runner", system({ kind: "oauth2", clientSecret: "raw-secret" }))).length).toBeGreaterThan(0);
  });
});
