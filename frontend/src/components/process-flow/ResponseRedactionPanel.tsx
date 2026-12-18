/**
 * 外部システムの工程の「応答の伏せ字」(#1653) の編集。
 * 「応答の秘密らしい行を伏せる」を入れると、決まった型の組 (秘密らしい語・鍵の形) を既定で入れ、
 * 自分の型 (1 行に 1 つ)・伏せる範囲・置き換える文字・見る欄・大文字と小文字の区別・端末の文字の扱いを書ける。
 * 外部システムの工程 (responseRedaction) と、応答の流しの上流 (relay.redaction) の両方で使う。外すと宣言ごと取り除く。
 * 原本の形が崩れていても (AI や手書きの誤り) 落ちないよう、配列・物かどうかを確かめてから読む。
 * 仕様: docs/spec/process-flow-external-system.md「応答の伏せ字」
 */
import { useId, useState } from "react";
import { DEFAULT_REDACTION_REPLACEMENT, responseRedactionProblems } from "@harmony/shared";
import type { ResponseRedaction } from "../../types/v3";

interface Props {
  value: ResponseRedaction | undefined;
  readOnly?: boolean;
  onChange: (next: ResponseRedaction | undefined) => void;
  onCommit?: () => void;
  /** data-testid の頭 (同じ画面に 2 つ置くとき。既定 response-redaction) */
  testIdPrefix?: string;
  /** 入れる欄の見出し (既定: 応答の秘密らしい行を伏せる (応答の伏せ字)) */
  label?: string;
  /** 当てる時の説明 (既定: 外部システムの工程の説明) */
  note?: string;
  /** 宣言の指摘をこの欄に出すか (流しの欄は、流しの指摘にまとめて出すので出さない) */
  showProblems?: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
// 型は前後の空白も型のうちなので削らない (空の行と行の終わりの \r だけ除く)
const linesOf = (text: string): string[] => text.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l !== "");
const fieldsOf = (text: string): string[] => text.split(/[\s,、]+/).map((l) => l.trim()).filter((l) => l !== "");

/** 欄を取り除いた宣言 (空の欄を原本に残さない) */
function set<K extends keyof ResponseRedaction>(r: ResponseRedaction, k: K, v: ResponseRedaction[K] | undefined): ResponseRedaction {
  const next = { ...r };
  if (v === undefined) delete next[k];
  else next[k] = v;
  return next;
}

export function ResponseRedactionPanel({ value, readOnly, onChange, onCommit, testIdPrefix = "response-redaction", label = "応答の秘密らしい行を伏せる (応答の伏せ字)", note, showProblems = true }: Props) {
  const t = (k?: string) => (k ? `${testIdPrefix}-${k}` : testIdPrefix);
  const uid = useId();
  const r = isRecord(value) ? (value as ResponseRedaction) : undefined;
  const patterns = strList(r?.patterns);
  const fields = strList(r?.fields);
  // 打っている途中の文字 (改行・区切りの途中で消えないよう、原本とは別に持つ)。原本が外から変わったら作り直す
  const [patDraft, setPatDraft] = useState(patterns.join("\n"));
  const [fieldDraft, setFieldDraft] = useState(fields.join(", "));
  const [seen, setSeen] = useState({ p: patterns.join("\n"), f: fields.join(",") });
  if (seen.p !== patterns.join("\n") || seen.f !== fields.join(",")) {
    if (linesOf(patDraft).join("\n") !== patterns.join("\n")) setPatDraft(patterns.join("\n"));
    if (fieldsOf(fieldDraft).join(",") !== fields.join(",")) setFieldDraft(fields.join(", "));
    setSeen({ p: patterns.join("\n"), f: fields.join(",") });
  }
  const problems = r ? responseRedactionProblems(r) : [];
  const id = (k: string) => `${uid}-${k}`;

  return (
    <div className="response-redaction-panel mb-2" data-testid={t()} data-field-path="responseRedaction">
      <div className="form-check">
        <input id={id("on")} type="checkbox" className="form-check-input" data-testid={t("on")} checked={!!r} disabled={readOnly}
          onChange={(e) => { onChange(e.target.checked ? { preset: "secretLike" } : undefined); onCommit?.(); }} />
        <label htmlFor={id("on")} className="form-check-label small">{label}</label>
      </div>
      {r && (
        <div className="ms-3 mt-1">
          <p className="small text-muted mb-1">{note ?? "応答を受け取った直後 (成功の判定・結果の変数・キャッシュの前) に、応答の中の文字を行ごとに見て、合う行を伏せます。"} 置き換える文字の既定は「{DEFAULT_REDACTION_REPLACEMENT}」です。</p>
          <div className="form-check">
            <input id={id("preset")} type="checkbox" className="form-check-input" data-testid={t("preset")} checked={r.preset === "secretLike"} disabled={readOnly}
              onChange={(e) => {
                // 型も無いまま決まった組を外すと、何も伏せない宣言 ({}) が残るので、宣言ごと外す
                onChange(e.target.checked ? set(r, "preset", "secretLike") : patterns.length ? set(r, "preset", undefined) : undefined);
                onCommit?.();
              }} />
            <label htmlFor={id("preset")} className="form-check-label small">決まった型の組: 秘密らしい語 (password・secret・token・api key・key= など) と鍵の形 (合う行はいつも丸ごと伏せる。秘密を表す名前の欄の値も伏せる)</label>
          </div>
          <div className="form-check">
            <input id={id("preset-assign")} type="checkbox" className="form-check-input" data-testid={t("preset-assign")} checked={r.preset === "secretAssign"} disabled={readOnly}
              onChange={(e) => {
                onChange(e.target.checked ? set(r, "preset", "secretAssign") : patterns.length ? set(r, "preset", undefined) : undefined);
                onCommit?.();
              }} />
            <label htmlFor={id("preset-assign")} className="form-check-label small">決まった型の組 (絞る): 秘密らしい名前に値の代入がある行と鍵の形の行だけを行ごと伏せる (説明の文・条件文・「max_tokens: 12,345」のような使用量は読めるまま。上の組とはどちらか 1 つ)</label>
          </div>
          <label htmlFor={id("patterns")} className="form-label small mb-0 mt-1">自分の型 (正規表現。1 行に 1 つ)</label>
          <textarea id={id("patterns")} className="form-control form-control-sm" rows={2} data-testid={t("patterns")} value={patDraft} readOnly={readOnly}
            placeholder={"例: ata_\natd_"} style={{ fontFamily: "monospace" }}
            onChange={(e) => {
              setPatDraft(e.target.value);
              const next = linesOf(e.target.value);
              onChange(set(r, "patterns", next.length ? next : undefined));
            }}
            onBlur={onCommit} />
          <div className="row g-2 mt-1 align-items-end">
            <div className="col-auto">
              <label htmlFor={id("scope")} className="form-label small mb-0">伏せる範囲</label>
              <select id={id("scope")} className="form-select form-select-sm" data-testid={t("scope")} value={r.scope ?? "line"} disabled={readOnly}
                onChange={(e) => { onChange(set(r, "scope", e.target.value === "match" ? "match" : undefined)); onCommit?.(); }}>
                <option value="line">合った行を丸ごと</option>
                <option value="match">合った所だけ (組は値・鍵の形だけ。名前は残る)</option>
              </select>
            </div>
            <div className="col-auto">
              <label htmlFor={id("replacement")} className="form-label small mb-0">置き換える文字</label>
              <input id={id("replacement")} className="form-control form-control-sm" data-testid={t("replacement")} value={typeof r.replacement === "string" ? r.replacement : ""} readOnly={readOnly}
                placeholder={`既定: ${DEFAULT_REDACTION_REPLACEMENT}`} style={{ width: 120 }}
                onChange={(e) => onChange(set(r, "replacement", e.target.value === "" ? undefined : e.target.value))} onBlur={onCommit} />
            </div>
            <div className="col">
              <label htmlFor={id("fields")} className="form-label small mb-0">見る欄 (省くと応答の中の文字をすべて)</label>
              <input id={id("fields")} className="form-control form-control-sm" data-testid={t("fields")} value={fieldDraft} readOnly={readOnly}
                placeholder="例: screen, data.text" style={{ fontFamily: "monospace" }}
                onChange={(e) => {
                  setFieldDraft(e.target.value);
                  const next = fieldsOf(e.target.value);
                  onChange(set(r, "fields", next.length ? next : undefined));
                }}
                onBlur={onCommit} />
            </div>
          </div>
          <div className="form-check mt-1">
            <input id={id("case")} type="checkbox" className="form-check-input" data-testid={t("case")} checked={r.ignoreCase === false} disabled={readOnly}
              onChange={(e) => { onChange(set(r, "ignoreCase", e.target.checked ? false : undefined)); onCommit?.(); }} />
            <label htmlFor={id("case")} className="form-check-label small">自分の型で、大文字と小文字を区別する</label>
          </div>
          <div className="form-check">
            <input id={id("terminal")} type="checkbox" className="form-check-input" data-testid={t("terminal")} checked={r.terminal === true} disabled={readOnly}
              onChange={(e) => { onChange(set(r, "terminal", e.target.checked ? true : undefined)); onCommit?.(); }} />
            <label htmlFor={id("terminal")} className="form-check-label small">端末の画面の文字として扱う (色の指定だけを残し、ほかの制御の並びを落として見分ける)</label>
          </div>
          {showProblems && problems.length > 0 && (
            <ul className="small mb-1" data-testid={t("problems")} style={{ color: "var(--hm-warning)" }}>
              {problems.map((m) => <li key={m}>{m}</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
