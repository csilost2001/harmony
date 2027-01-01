/**
 * プロジェクトの見た目の決めごと (汎用定義 design-tokens。#1859) を読み込む。
 * 紙面 (見本) は、これを CSS の変数 (--pv-*) にして描く。プロジェクトに 1 つが決まりで、複数あれば名前の順の最初を使う。
 * 決めごとが無い・読めない (backend に繋がっていない単体の試験など) ときは undefined (紙面は今までの見た目のまま)。
 */
import { useEffect, useState } from "react";
import { pickDesignTokens } from "@harmony/shared";
import { listAllGenericDefinitionsRaw, onLocalGenericDefinitionChange } from "../../store/genericDefinitionStore";
import { mcpBridge } from "../../mcp/mcpBridge";

export type DesignTokensDef = { kind: string; name: string; [k: string]: unknown };

export async function loadDesignTokens(): Promise<DesignTokensDef | undefined> {
  try {
    const all = (await listAllGenericDefinitionsRaw("design-tokens")) as DesignTokensDef[];
    return pickDesignTokens(all.filter((g) => g && typeof g.name === "string").map((g) => ({ ...g, kind: "design-tokens" }))).def;
  } catch {
    return undefined;
  }
}

/**
 * skip = 呼び出し側が決めごとを渡している (読み込まない)。
 * 決めごとが保存・削除されたら (backend の汎用定義の変更の知らせと、この画面の中の保存・削除の知らせ) 読み直す:
 * 決めごとを 1 か所直すと、開いている画面デザイナの見本も変わる
 */
export function useDesignTokens(skip = false): { def: DesignTokensDef | undefined; loaded: boolean } {
  const [state, setState] = useState<{ def: DesignTokensDef | undefined; loaded: boolean }>({ def: undefined, loaded: false });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (skip) return;
    let cancelled = false;
    void loadDesignTokens().then((def) => { if (!cancelled) setState({ def, loaded: true }); });
    return () => { cancelled = true; };
  }, [skip, version]);
  useEffect(() => {
    if (skip) return;
    const offBroadcast = mcpBridge.onBroadcast("genericDefinitionChanged", (data) => {
      if ((data as { kind?: string } | null)?.kind === "design-tokens") setVersion((v) => v + 1);
    });
    // 一覧からの保存・削除 (backend の知らせが自分の画面に届かない道) も読み直す
    const offLocal = onLocalGenericDefinitionChange((kind) => { if (kind === "design-tokens") setVersion((v) => v + 1); });
    return () => { offBroadcast(); offLocal(); };
  }, [skip]);
  return state;
}
