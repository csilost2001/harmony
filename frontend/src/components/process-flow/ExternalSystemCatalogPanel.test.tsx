/** 外部システムの目録の編集: 認証が oauth2 のときだけ、鍵を取ってから呼ぶ (client credentials) 欄を出す (#1631) */
import { afterEach, describe, expect, it } from "vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ProcessFlow } from "../../types/v3";
import { vi } from "vitest";
const loadProjectCatalogs = vi.fn();
vi.mock("../../mcp/mcpBridge", () => ({ mcpBridge: { request: (m: string) => (m === "loadProjectCatalogs" ? loadProjectCatalogs() : Promise.reject(new Error(m))) } }));
import { ExternalSystemCatalogPanel } from "./ExternalSystemCatalogPanel";

function Host({ initial }: { initial: ProcessFlow }) {
  const [g, setG] = useState(initial);
  return (
    <>
      <ExternalSystemCatalogPanel group={g} onChange={setG} render="bodyOnly" />
      <pre data-testid="dump">{JSON.stringify(g.context?.catalogs?.externalSystems)}</pre>
    </>
  );
}
const flow = (auth: Record<string, unknown>, secrets?: Record<string, unknown>): ProcessFlow =>
  ({ meta: { id: "f1", name: "F" }, context: { catalogs: { externalSystems: { runner: { name: "Runner", auth } }, ...(secrets ? { secrets } : {}) } }, actions: [] } as unknown as ProcessFlow);
const dump = () => JSON.parse(screen.getByTestId("dump").textContent ?? "{}");

describe("ExternalSystemCatalogPanel — client credentials (#1631)", () => {
  afterEach(() => { cleanup(); loadProjectCatalogs.mockReset(); });

  it("oauth2 以外では、鍵を取ってから呼ぶ欄を出さない", () => {
    render(<Host initial={flow({ kind: "bearer" })} />);
    expect(screen.queryByLabelText("鍵の取り先")).toBeNull();
  });

  it("oauth2 では取り先・audience・scope・client の id と secret の参照を入れられる (目録の秘密情報から選ぶ)", () => {
    render(<Host initial={flow({ kind: "oauth2" }, { runnerClientId: { source: "env", name: "RUNNER_CLIENT_ID" }, runnerClientSecret: { source: "env", name: "RUNNER_CLIENT_SECRET" } })} />);
    fireEvent.change(screen.getByLabelText("鍵の取り先"), { target: { value: " https://auth.example/oauth2/token " } });
    fireEvent.blur(screen.getByLabelText("鍵の取り先")); // 前後の空白は欄を離れたときに取る
    fireEvent.change(screen.getByLabelText("audience"), { target: { value: "https://runner.example" } });
    fireEvent.change(screen.getByLabelText("scope"), { target: { value: "runner:invoke" } });
    fireEvent.change(screen.getByLabelText("client の id の参照"), { target: { value: "@secret.runnerClientId" } });
    fireEvent.change(screen.getByLabelText("client の secret の参照"), { target: { value: "@secret.runnerClientSecret" } });
    expect(dump().runner.auth).toEqual({ kind: "oauth2", tokenUrl: "https://auth.example/oauth2/token", audience: "https://runner.example", scope: "runner:invoke", clientIdRef: "@secret.runnerClientId", clientSecretRef: "@secret.runnerClientSecret" });
    fireEvent.change(screen.getByLabelText("scope"), { target: { value: "" } });
    expect(dump().runner.auth).not.toHaveProperty("scope");
  });

  it("秘密情報の目録が無ければ、参照を文字で入れる。目録に無い値は「目録に無い」と出す", () => {
    render(<Host initial={flow({ kind: "oauth2", clientSecretRef: "@secret.gone" }, { other: { source: "env", name: "OTHER" } })} />);
    expect(screen.getByRole("option", { name: "@secret.gone (目録に無い)" })).toBeTruthy();
    cleanup();
    render(<Host initial={flow({ kind: "oauth2" })} />);
    fireEvent.change(screen.getByLabelText("client の id の参照"), { target: { value: "@secret.cid" } });
    expect(dump().runner.auth.clientIdRef).toBe("@secret.cid");
  });

  it("打っている途中の空白は消さない (空白で区切った scope)。欄を離れたときに前後の空白を取る", () => {
    render(<Host initial={flow({ kind: "oauth2" })} />);
    fireEvent.change(screen.getByLabelText("scope"), { target: { value: "runner:invoke " } });
    expect((screen.getByLabelText("scope") as HTMLInputElement).value).toBe("runner:invoke ");
    fireEvent.change(screen.getByLabelText("scope"), { target: { value: " runner:invoke runner:read " } });
    fireEvent.blur(screen.getByLabelText("scope"));
    expect(dump().runner.auth.scope).toBe("runner:invoke runner:read");
  });

  it("方式を oauth2 からほかに変えると、隠れる欄 (鍵の取り先など) も消す", () => {
    render(<Host initial={flow({ kind: "oauth2", tokenUrl: "https://x", audience: "a", scope: "s", clientIdRef: "@secret.i", clientSecretRef: "@secret.s" })} />);
    fireEvent.change(screen.getByDisplayValue("OAuth 2.0"), { target: { value: "bearer" } });
    expect(dump().runner.auth).toEqual({ kind: "bearer" });
  });

  it("プロジェクト共通の目録の秘密情報も選べる (目録に無い、と出さない)", async () => {
    loadProjectCatalogs.mockResolvedValue({ secrets: { runnerClientSecret: { source: "env", name: "RUNNER_CLIENT_SECRET" } } });
    render(<Host initial={flow({ kind: "oauth2", clientSecretRef: "@secret.runnerClientSecret" }, { local: { source: "env", name: "L" } })} />);
    expect((await screen.findAllByRole("option", { name: "@secret.runnerClientSecret" })).length).toBeGreaterThan(0);
    expect(screen.queryByRole("option", { name: "@secret.runnerClientSecret (目録に無い)" })).toBeNull();
  });
});
