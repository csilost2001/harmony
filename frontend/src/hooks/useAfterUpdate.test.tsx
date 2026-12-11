/**
 * useAfterUpdate (#1627): 更新関数の中で決まった値を使う処理が、その更新を描いたのと同じ処理の中で済むこと。
 *
 * useEffect で行うと、「行は増えたが、選んだ行はまだ前のまま」の画面のあとに、別の処理 (キー入力など) が入れる。
 * 全件の E2E では、Ctrl+Enter で足したカラムの物理名の 1 文字目が、前のカラムへ入った (table-keyboard)。
 * ここでは、act の外で通常の優先度の更新を起こし、画面が変わった直後 (MutationObserver の通知。その処理が終わった直後に呼ばれる) に、
 * 選んだ行がもう新しい行になっていることを確かめる。useEffect に戻すと、このときはまだ前の値で落ちる。
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { useAfterUpdate } from "./useAfterUpdate";

type Add = (id: string) => void;

function Probe({ onReady }: { onReady: (add: Add) => void }) {
  const [items, setItems] = useState<string[]>([]);
  const [active, setActive] = useState("");
  const afterUpdate = useAfterUpdate();
  useEffect(() => {
    onReady((id) => setItems((prev) => { afterUpdate(() => setActive(id)); return [...prev, id]; }));
  }, [onReady, afterUpdate]);
  return <div data-testid="probe" data-count={items.length} data-active={active} />;
}

const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const prevActEnv = g.IS_REACT_ACT_ENVIRONMENT;
afterEach(() => { g.IS_REACT_ACT_ENVIRONMENT = prevActEnv; });

describe("useAfterUpdate", () => {
  it("行が増えた画面になった時点で、選んだ行ももう新しい行になっている (間に別の処理が入らない)", async () => {
    let add: Add = () => undefined;
    const { getByTestId } = render(<Probe onReady={(a) => { add = a; }} />);
    const probe = getByTestId("probe");

    // act の外で、通常の優先度の更新 (キー入力の処理ではない) を起こす。描画は React の予定に任せる
    g.IS_REACT_ACT_ENVIRONMENT = false;
    const seen: string[] = [];
    const observer = new MutationObserver(() => {
      if (probe.dataset.count === "1" && seen.length === 0) seen.push(probe.dataset.active ?? "");
    });
    observer.observe(probe, { attributes: true });
    add("col-03");

    await waitFor(() => expect(probe.dataset.active).toBe("col-03"));
    observer.disconnect();
    expect(seen).toEqual(["col-03"]); // 行が増えた最初の画面で、もう選ばれている
  });
});
