import { useState } from "react";
import { formOf, type MultilineForm } from "@harmony/shared";

/** 編集欄が覚えておく、値の書かれた形 */
export interface MultilineFormState {
  /** lines = 行の配列で書かれていた / text = 文字列 1 つで書かれていた */
  form: MultilineForm;
  /** 複数行の欄 (textarea) で見せるか。行の配列と、改行を含む文字列。一度 true になったら、同じ工程のあいだは変えない (打っている途中で欄が入れ替わらない) */
  area: boolean;
}

const DEFAULT: MultilineFormState = { form: "text", area: false };

function seen(v: unknown): MultilineFormState | null {
  const form = formOf(v);
  return form ? { form, area: form === "lines" || (typeof v === "string" && /[\r\n]/.test(v)) } : null;
}

/**
 * sql・naturalQuery・compute.expression の編集欄が、値の書かれた形 (行の配列か文字列か) を覚える (#1686)。
 * 欄を一度空にすると値が消えて形が分からなくなるので、空のあいだは直前の形を保ち、打ち直したら同じ形で保存できるようにする。
 * key (工程の id など) が変わったら、新しい値から覚え直す。
 */
export function useMultilineForm(key: string, value: unknown): MultilineFormState {
  const now = seen(value);
  const [st, setSt] = useState<MultilineFormState & { key: string }>(() => ({ key, ...(now ?? DEFAULT) }));
  let cur = st;
  if (st.key !== key) cur = { key, ...(now ?? DEFAULT) };
  else if (now && (now.form !== st.form || (now.area && !st.area))) cur = { key, form: now.form, area: st.area || now.area };
  if (cur !== st) setSt(cur);
  return cur;
}
