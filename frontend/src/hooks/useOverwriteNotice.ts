/**
 * 上書き確認の窓に出す「上書きすると消える、ほかで足されたもの」の知らせ (#1831)。
 * 確認が出たときに compute で原本を読み、その確認の間だけ知らせを返す (別の確認には、前の確認の知らせを出さない)
 */
import { useEffect, useRef, useState } from "react";

export function useOverwriteNotice(conflict: unknown, compute: () => Promise<string | null>): string | null {
  const [noticeOf, setNoticeOf] = useState<{ conflict: unknown; text: string | null } | null>(null);
  // compute は確認が出たときの画面の中身を読む関数 (確認ごとに 1 回だけ呼ぶ。毎回の描画で変わる関数を、読み直しのきっかけにしない)
  const computeRef = useRef(compute);
  useEffect(() => { computeRef.current = compute; });
  useEffect(() => {
    if (!conflict) return;
    let alive = true;
    computeRef.current().then((text) => { if (alive) setNoticeOf({ conflict, text }); }).catch(() => undefined);
    return () => { alive = false; };
  }, [conflict]);
  return noticeOf && noticeOf.conflict === conflict ? noticeOf.text : null;
}
