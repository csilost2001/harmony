/**
 * 要確認の「直す」・URL の末尾 (`#item=phone/maxLength` など) で、この編集画面の項目・列・工程などを選ぶ (#1767)。
 * 各編集画面は、これを 1 か所呼ぶだけにする。選ぶ・開く (表示の状態) だけで、編集は始めず、設計を変えない。
 * 欄を探して印を付けるのは、画面全体の仕組み (DeepLinkControl・utils/issueJump.ts)。
 *
 * select: 選ぶ。まだ選べない (読み込み中・中身に無い) ときは false を返す (少し待って、また呼ばれる)
 * path: この編集画面の道 (例 `/table/edit/${tableId}`)。URL がこの道のときだけ呼ばれる。undefined なら呼ばれない
 */
import { useEffect, useMemo } from "react";
import type { DeepLink, DeepLinkKind } from "../utils/deepLink";
import { registerJumpSelector } from "../utils/issueJump";
import { useLatestRef } from "./useLatestRef";

export function useJumpSelect(kinds: DeepLinkKind | readonly DeepLinkKind[], path: string | undefined, select: (link: DeepLink) => boolean | void): void {
  const latest = useLatestRef(select);
  const key = typeof kinds === "string" ? kinds : kinds.join(",");
  const list = useMemo(() => key.split(",") as DeepLinkKind[], [key]);
  useEffect(() => {
    if (!path) return;
    return registerJumpSelector({ kinds: list, path, select: (l) => latest.current(l) });
  }, [list, path, latest]);
}
