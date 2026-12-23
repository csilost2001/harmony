/**
 * サーバ (backend) とつながっているか (#1764)。保存の状態の文で、切れているあいだに「保存済み」と出さないために使う。
 * 最初につながる前 (読み込み中) は、つながっているものとして扱う (起動のたびに「切れています」と出さない)
 */
import { useEffect, useState } from "react";
import { mcpBridge } from "../mcp/mcpBridge";

export function useBridgeConnected(): boolean {
  const [everConnected, setEverConnected] = useState(() => mcpBridge.getStatus?.() === "connected");
  const [connected, setConnected] = useState(() => mcpBridge.getStatus?.() !== "disconnected" && mcpBridge.getStatus?.() !== "failed");
  useEffect(() => {
    if (typeof mcpBridge.onStatusChange !== "function") return;
    return mcpBridge.onStatusChange((s) => {
      if (s === "connected") { setEverConnected(true); setConnected(true); return; }
      setConnected(false);
    });
  }, []);
  return !everConnected || connected;
}
