import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ResponseStreamEditor } from "./ResponseStreamEditor";
import type { HttpResponseSpec } from "../../types/v3";

const resp = (extra: Record<string, unknown>) => ({ id: "r", status: 200, ...extra }) as unknown as HttpResponseSpec;

describe("応答の流しの編集 (#1635 の 2 段目)", () => {
  it("入れると contentType を text/event-stream にし、外すと取り除く", () => {
    const onChange = vi.fn();
    const { rerender } = render(<ResponseStreamEditor response={resp({ contentType: "application/json" })} index={0} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("response-stream-toggle-0"));
    expect(onChange).toHaveBeenLastCalledWith({ stream: { relay: { systemRef: "", path: "" } }, contentType: "text/event-stream" });
    rerender(<ResponseStreamEditor response={resp({ contentType: "text/event-stream", stream: { relay: { systemRef: "", path: "" } } })} index={0} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("response-stream-toggle-0"));
    expect(onChange).toHaveBeenLastCalledWith({ stream: undefined, contentType: undefined });
  });

  it("形の崩れた流し (events が文字・relay が無い) でも落ちない。目録に無い上流を知らせる", () => {
    render(<ResponseStreamEditor response={resp({ stream: { events: "screen", relay: { systemRef: "nope", path: "/p" } } })} index={0} externalSystems={["runner"]} onChange={() => undefined} />);
    expect(screen.getByTestId("response-stream-system-unknown-0").textContent).toContain("nope");
  });

  it("数の欄は、値が変わらなければ反映しない (通り抜けただけで変更ありにしない)", () => {
    const onChange = vi.fn();
    render(<ResponseStreamEditor response={resp({ contentType: "text/event-stream", stream: { relay: { systemRef: "r", path: "/p" }, heartbeatSeconds: 15 } })} index={0} onChange={onChange} />);
    fireEvent.blur(screen.getByTestId("response-stream-heartbeat-0"));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("response-stream-heartbeat-0"), { target: { value: "0" } });
    fireEvent.blur(screen.getByTestId("response-stream-heartbeat-0"));
    expect(onChange).not.toHaveBeenCalled(); // 誤った値は反映せず元に戻す
    expect((screen.getByTestId("response-stream-heartbeat-0") as HTMLInputElement).value).toBe("15");
  });
});

describe("定期的に読む源 (#1673)", () => {
  it("出来事・表の欄は、打っている間に作り直されない (1 文字ずつ打てる)。源を消すと、残りの源は自分の値のまま", async () => {
    const { useState } = await import("react");
    function Host() {
      const [r, setR] = useState(resp({ contentType: "text/event-stream", stream: { relay: { systemRef: "r", path: "/p" } } }));
      return <ResponseStreamEditor response={r} index={0} onChange={(p) => setR((x) => ({ ...x, ...p }))} />;
    }
    render(<Host />);
    fireEvent.click(screen.getByTestId("response-stream-source-add-0"));
    const ev = screen.getByTestId("response-stream-source-event-0-0");
    for (const v of ["r", "ru", "run"]) {
      fireEvent.change(screen.getByTestId("response-stream-source-event-0-0"), { target: { value: v } });
      expect(screen.getByTestId("response-stream-source-event-0-0")).toBe(ev); // 同じ欄のまま (作り直されていない)
    }
    fireEvent.click(screen.getByTestId("response-stream-source-add-0"));
    fireEvent.change(screen.getByTestId("response-stream-source-event-1-0"), { target: { value: "other" } });
    fireEvent.click(screen.getByTestId("response-stream-source-remove-0-0"));
    expect((screen.getByTestId("response-stream-source-event-0-0") as HTMLInputElement).value).toBe("other");
  });
});

describe("上流の行の伏せ字 (relay.redaction。#1653)", () => {
  const base = { contentType: "text/event-stream", stream: { relay: { systemRef: "runner", path: "/rpc/sessions.read" }, lineFilter: { module: "server/src/stream/screen-filter.ts", export: "maskScreenLine" } } };
  it("入れると relay に redaction を足し (ほかの欄は残す)、外すと取り除く", () => {
    const onChange = vi.fn();
    const { rerender } = render(<ResponseStreamEditor response={resp(base)} index={0} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("response-stream-redaction-0-on"));
    expect(onChange).toHaveBeenLastCalledWith({ stream: { ...base.stream, relay: { ...base.stream.relay, redaction: { preset: "secretLike" } } } });
    const withR = { ...base, stream: { ...base.stream, relay: { ...base.stream.relay, redaction: { preset: "secretLike" as const } } } };
    rerender(<ResponseStreamEditor response={resp(withR)} index={0} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("response-stream-redaction-0-terminal"));
    expect(onChange).toHaveBeenLastCalledWith({ stream: { ...base.stream, relay: { ...base.stream.relay, redaction: { preset: "secretLike", terminal: true } } } });
    fireEvent.click(screen.getByTestId("response-stream-redaction-0-on"));
    expect(onChange).toHaveBeenLastCalledWith({ stream: base.stream });
  });
  it("誤った伏せ字は、流しの指摘にも出る", () => {
    render(<ResponseStreamEditor response={resp({ ...base, stream: { ...base.stream, relay: { ...base.stream.relay, redaction: { patterns: ["(a"] } } } })} index={0} onChange={() => undefined} />);
    expect(screen.getByTestId("response-stream-problems-0").textContent).toContain("上流の行の伏せ字");
    expect(screen.getByTestId("response-stream-problems-0").textContent).toContain("正規表現として読めません");
    // 同じ指摘を伏せ字の欄で 2 回出さない
    expect(screen.queryByTestId("response-stream-redaction-0-problems")).toBeNull();
  });
});
