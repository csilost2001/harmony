/**
 * 「詳しい設定」の畳み (#1766)。「基本だけ」のときだけ、めったに使わない設定を畳む。「すべて」のときは、畳まずに今までどおり出す。
 *
 * - 中の設定に値が入っていれば、はじめから開いて出し、見出しに「値あり N 件」を添える (使っている設定を隠さない)。
 *   利用者が閉じても、件数は見出しに残る
 * - 要確認の「直す」が中の欄へ飛んだときは、飛ぶ仕組みが畳みを開く (utils/issueJump.ts の markJumpField。表示の設定は書き換えない)
 */
import { useEffect, useState, type ReactNode } from "react";
import { useBasicOnly } from "../../store/featureLevelStore";
import "../../styles/advancedFold.css";

export function AdvancedFold({ filled, children, testId = "advanced-fold", label = "詳しい設定" }: {
  /** 中の設定のうち、値が入っている数 */
  filled: number;
  children: ReactNode;
  testId?: string;
  label?: string;
}) {
  const basicOnly = useBasicOnly();
  // 値の入った設定はいつも見せる: 値があれば開いて始める (開いたあとは利用者の開け閉めに任せる)
  const [open, setOpen] = useState(filled > 0);
  // あとから値が入った (読み込み・取り込み・別の人の保存) ときも開く
  const hasValue = filled > 0;
  useEffect(() => { if (hasValue) setOpen(true); }, [hasValue]);
  if (!basicOnly) return <>{children}</>;
  return (
    <details className="adv-fold" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)} data-testid={testId}>
      <summary className="adv-fold-summary">
        {label}
        {filled > 0
          ? <span className="adv-fold-count" data-testid={`${testId}-count`}>値あり {filled} 件</span>
          : <span className="adv-fold-hint">めったに使わない設定 (表示の設定が「基本だけ」のため畳んでいます)</span>}
      </summary>
      <div className="adv-fold-body">{children}</div>
    </details>
  );
}
