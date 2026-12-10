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
