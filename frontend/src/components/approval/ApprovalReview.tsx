/**
 * 承認の確認 (#1856・#1858)。前に承認した版といまの版の「変わった所」を、番号つきの雲の囲み (図) と言葉の一覧で見せ、
 * その場で承認か差し戻しをする。図の部品を押すと、その部品に印 (マーカー) を付けられ、「印を付けて戻す」で差し戻せる。
 *
 * - PC (768px 以上): 左に図 (前の版 / いまの版 を切り替え。広い画面は並べる)、右に変わった所の一覧と操作
 * - スマホ (768px 未満): 図を幅いっぱいに出し、下の帯で 1 か所ずつ見る → 「承認へ」で一覧と操作
 * - 前の版の控えが無い古い承認は「前の版は控えがありません」と出し、いまの版を見て、そのまま承認・差し戻しができる
 * 承認と差し戻しは人だけの操作 (AI の道具には無い)。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useIsPhone } from "../../hooks/useIsPhone";
import {
  APPROVAL_LABELS, OPS_ENTITY_LABELS, STATUS_LABELS, anchorPathColumn, anchorPathItem, anchorPathLayoutNode, summarizeApprovalChanges,
  type ApprovalChange, type ApprovalState, type LayoutNode, type MarkerEntityType, type OpsEntityKind,
} from "@harmony/shared";
import { mcpBridge } from "../../mcp/mcpBridge";
import { opsApi, type ApprovalDiffResult } from "../../utils/opsApi";
import { reportFailure } from "../../utils/failureToast";
import { showToast } from "../../utils/toast";
import { generateUUID } from "../../utils/uuid";
import { isImeComposing } from "../../utils/imeKeys";
import { getUserName } from "../../utils/userIdentity";
import { useLayoutComponents } from "../../store/layoutComponentStore";
import { LayoutCanvas } from "../screen-layout/LayoutCanvas";
import type { ScreenItem } from "../../types/v3/screen-item";
import { ChangeClouds, ChangeNo, type CloudTarget } from "./ChangeClouds";
import "../../styles/screenLayout.css";
import "../../styles/approvalReview.css";

const MARKER_TYPE: Partial<Record<OpsEntityKind, MarkerEntityType>> = { screen: "screen", table: "table", processFlow: "processFlow", view: "view", viewDefinition: "viewDefinition", sequence: "sequence" };
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const fmtDate = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

interface Mark { id: string; kind: "todo" | "question"; body: string; where: string }
interface PinTarget { nodeId: string; label: string; fieldPath: string }

// ── 図 ────────────────────────────────────────────────────────────────────

function ScreenFigure({ doc, width, onPick }: { doc: unknown; width: number; onPick: (id: string) => void }) {
  const { components } = useLayoutComponents();
  const d = isRec(doc) ? doc : {};
  const nodes = (isRec(d.layout) && Array.isArray(d.layout.nodes) ? d.layout.nodes : []) as LayoutNode[];
  const items = (Array.isArray(d.items) ? d.items : []) as ScreenItem[];
  const none = useMemo(() => new Map<string, never>(), []);
  return (
    <LayoutCanvas nodes={nodes} items={items} width={width} density="standard" editable={false} showNotes={false} selectedId={null}
      screenNameById={none} issuesByNode={none} components={components} onSelect={(id) => { if (id) onPick(id); }} onDrop={() => undefined} />
  );
}

function TableFigure({ doc, onPick }: { doc: unknown; onPick: (id: string) => void }) {
  const d = isRec(doc) ? doc : {};
  const cols = (Array.isArray(d.columns) ? d.columns : []).filter(isRec);
  return (
    <div className="apr-table-paper">
      <h3>{String(d.name ?? d.id ?? "")} <small>{String(d.physicalName ?? "")}</small></h3>
      <table className="apr-table">
        <thead><tr><th>カラム</th><th>物理名</th><th>型</th><th>必須</th></tr></thead>
        <tbody>
          {cols.map((c) => (
            <tr key={String(c.id)} data-node-id={String(c.id)} onClick={() => onPick(String(c.id))} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) onPick(String(c.id)); }}>
              <td>{String(c.name ?? "")}</td><td><code>{String(c.physicalName ?? "")}</code></td>
              <td>{String(c.dataType ?? "")}{c.length !== undefined ? `(${String(c.length)}${c.scale !== undefined ? `,${String(c.scale)}` : ""})` : ""}</td>
              <td>{c.notNull || c.primaryKey ? "はい" : "いいえ"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Figure({ kind, doc, changes, side, current, onPick }: { kind: OpsEntityKind; doc: unknown; changes: readonly ApprovalChange[]; side: "before" | "after"; current: number | null; onPick: (id: string) => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(280, Math.min(1100, el.clientWidth - 2))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // この版にある要素だけを囲む (前の版: 消したもの・変えたもの / いまの版: 足したもの・変えたもの)
  const targets: CloudTarget[] = changes.filter((c) => (side === "before" ? c.type !== "added" : c.type !== "removed") && c.targets.length).map((c) => ({ no: c.no, ids: c.targets }));
  if (doc === null) return <div className="apr-figure apr-figure-empty" data-testid={`apr-figure-${side}`}><p>前の版は控えがありません</p></div>;
  const supported = kind === "screen" || kind === "table";
  return (
    <div className="apr-figure" ref={hostRef} data-testid={`apr-figure-${side}`} data-theme-audit-skip>
      {kind === "screen" ? <ScreenFigure doc={doc} width={width} onPick={onPick} /> : kind === "table" ? <TableFigure doc={doc} onPick={onPick} /> : null}
      {!supported && <p className="apr-hint">この種類の設計は、図で見られません。右 (下) の一覧で、変わった所を見ます。</p>}
      {supported && <ChangeClouds hostRef={hostRef} targets={targets} current={current} deps={`${side}:${width}:${changes.length}`} />}
    </div>
  );
}

// ── 本体 ──────────────────────────────────────────────────────────────────

export interface ApprovalReviewProps {
  kind: OpsEntityKind;
  id: string;
  onClose: () => void;
  onHome: () => void;
  /** 承認・差し戻しのあと、ほかに確認を待つ設計があれば、その件数と開き方 */
  nextCount?: number;
  onNext?: () => void;
  onChanged?: () => void;
  onOpenDesign?: () => void;
}

export function ApprovalReview({ kind, id, onClose, onHome, nextCount = 0, onNext, onChanged, onOpenDesign }: ApprovalReviewProps) {
  const mobile = useIsPhone();
  const [data, setData] = useState<ApprovalDiffResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [side, setSide] = useState<"before" | "after">("after");
  const [cur, setCur] = useState(0);
  const [step, setStep] = useState<"diff" | "approve">("diff");
  const [seen, setSeen] = useState<ReadonlySet<number>>(new Set());
  const [pin, setPin] = useState<PinTarget | null>(null);
  const [pinKind, setPinKind] = useState<Mark["kind"]>("todo");
  const [pinText, setPinText] = useState("");
  const [marks, setMarks] = useState<Mark[]>([]);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ to: ApprovalState; at: string; by: string } | null>(null);
  const [menu, setMenu] = useState(false);

  const load = useCallback(() => {
    opsApi.approvalDiff(kind, id).then((d) => { setData(d); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [kind, id]);
  // 開く設計が変わったら、見ていた状態を初めに戻す (effect でなく描画の中で直す)
  const target = `${kind}:${id}`;
  const [loadedFor, setLoadedFor] = useState(target);
  if (loadedFor !== target) {
    setLoadedFor(target);
    setData(null); setDone(null); setMarks([]); setStep("diff"); setCur(0); setSeen(new Set());
  }
  useEffect(() => { load(); }, [load]);

  const summary = useMemo(() => (data && data.basis !== "none" ? summarizeApprovalChanges(kind, data.before, data.after) : { changes: [], truncated: false }), [data, kind]);
  const changes = summary.changes;
  const current = changes[cur] ?? null;
  // 今の変更が変わったら、見た印を付け、消した所は前の版で見せる
  const [shown, setShown] = useState<ApprovalChange | null>(null);
  if (current !== shown) {
    setShown(current);
    if (current) {
      setSeen((s) => (s.has(current.no) ? s : new Set([...s, current.no])));
      setSide(current.type === "removed" ? "before" : "after");
    }
  }

  const can = (to: ApprovalState) => !!data?.nextStates.some((n) => n.to === to);
  const markerType = MARKER_TYPE[kind];

  const pick = (nodeId: string) => {
    if (!markerType || !data) return;
    const doc = (side === "before" ? data.before : data.after) as Rec | null;
    if (kind === "table") {
      const col = (Array.isArray(doc?.columns) ? doc!.columns : []).find((c) => isRec(c) && c.id === nodeId) as Rec | undefined;
      setPin({ nodeId, label: `カラム「${String(col?.name ?? nodeId)}」`, fieldPath: anchorPathColumn(nodeId) });
    } else if (kind === "screen") {
      let found: Rec | undefined;
      const walk = (arr: unknown) => { if (!Array.isArray(arr)) return; for (const n of arr) { if (!isRec(n)) continue; if (n.id === nodeId) found = n; walk(n.children); } };
      walk(isRec(doc?.layout) ? doc!.layout.nodes : []);
      const ref = typeof found?.itemRef === "string" ? found.itemRef : null;
      const item = ref && Array.isArray(doc?.items) ? (doc!.items as Rec[]).find((i) => i.id === ref) : undefined;
      const props = isRec(found?.props) ? found!.props : {};
      const name = String(item?.label ?? props.label ?? props.text ?? nodeId);
      setPin({ nodeId, label: `「${name}」`, fieldPath: ref ? anchorPathItem(ref) : anchorPathLayoutNode(nodeId) });
    }
    setPinText("");
    setPinKind("todo");
  };

  const addMark = async () => {
    if (!pin || !markerType || !pinText.trim()) return;
    setBusy(true);
    try {
      const marker = { id: generateUUID(), kind: pinKind, body: pinText.trim(), anchor: { fieldPath: pin.fieldPath }, author: "human", createdAt: new Date().toISOString() };
      await mcpBridge.request("applyMarkerChanges", { entityType: markerType, entityId: id, changes: { added: [marker], updated: [], removedIds: [] } });
      setMarks((m) => [...m, { id: marker.id, kind: pinKind, body: marker.body, where: pin.label }]);
      setPin(null);
    } catch (e) { reportFailure(e, "承認の確認の印の追加"); } finally { setBusy(false); }
  };

  const go = async (to: ApprovalState, reason?: string) => {
    setBusy(true);
    try {
      // 見た版の印を渡す。見ている間に変わっていれば、サーバが断る (見ていない変更まで承認しない。#1856)
      await opsApi.approvalTransition(kind, id, to, reason, to === "approved" || to === "rejected" ? data?.currentHash : undefined);
      setDone({ to, at: new Date().toISOString(), by: getUserName() || "(名前なし)" });
      setRejecting(false);
      onChanged?.();
    } catch (e) {
      if (String((e as Error)?.message ?? e).includes("見ている間に")) {
        // 読み直して、変わった所を出し直す (付けた印はファイルに入っているので残る)
        showToast("見ている間に設計が変わりました。変わった所を読み直しました。もう一度確かめてください", "info");
        setStep("diff"); setCur(0); setSeen(new Set());
        load();
      } else reportFailure(e, "承認の確認の操作");
    } finally { setBusy(false); }
  };
  const rejectWithMarks = () => {
    const text = note.trim() || `印を ${marks.length} 件付けました: ${marks.map((m) => `${m.where} ${m.body}`).join(" / ")}`.slice(0, 1000);
    void go("rejected", text);
  };

  const name = data?.name ?? id;
  const header = (
    <header className="apr-top">
      <button type="button" className="apr-icon-btn" onClick={onHome} aria-label="ホームへ戻る" title="ホームへ戻る" data-testid="apr-home"><i className="bi bi-house" /></button>
      <h2 className="apr-title"><span>{name}</span> <small>{OPS_ENTITY_LABELS[kind]}{done ? ` ・ ${STATUS_LABELS[done.to]}` : data ? ` ・ ${STATUS_LABELS[data.status]}` : ""}</small></h2>
      <span className="apr-menu-wrap">
        <button type="button" className="apr-icon-btn" onClick={() => setMenu((v) => !v)} aria-label="その他" aria-haspopup="menu" aria-expanded={menu} data-testid="apr-more"><i className="bi bi-three-dots" /></button>
        {menu && (
          <div className="apr-menu" role="menu">
            {onOpenDesign && <button type="button" role="menuitem" onClick={() => { setMenu(false); onOpenDesign(); }}>設計を開く</button>}
            {can("draft") && !done && <button type="button" role="menuitem" onClick={() => { setMenu(false); void go("draft"); }}>下書きに戻す</button>}
            <button type="button" role="menuitem" onClick={() => { setMenu(false); onClose(); }} data-testid="apr-close">閉じる</button>
          </div>
        )}
      </span>
    </header>
  );

  if (error) return <div className="apr-root" role="dialog" aria-label="承認の確認">{header}<p className="apr-alert" role="alert">読み込めませんでした: {error}</p></div>;
  if (!data) return <div className="apr-root" role="dialog" aria-label="承認の確認">{header}<p className="apr-hint apr-pad">読み込んでいます…</p></div>;

  if (done) {
    const d = new Date(done.at);
    return (
      <div className="apr-root" role="dialog" aria-label="承認の確認" data-testid="apr-done">
        {header}
        <div className="apr-done">
          {done.to === "approved" ? (
            <div className="apr-stamp" aria-hidden="true"><b>承認</b><span>{`${String(d.getFullYear()).slice(2)}.${d.getMonth() + 1}.${d.getDate()}`}</span><b>{done.by.slice(0, 6)}</b></div>
          ) : <i className="bi bi-arrow-return-left apr-done-icon" aria-hidden="true" />}
          <h3 data-testid="apr-done-title">{done.to === "approved" ? "承認しました" : done.to === "rejected" ? "差し戻しました" : `「${APPROVAL_LABELS[done.to]}」にしました`}</h3>
          <p className="apr-hint">{done.to === "approved" ? "この版を基準にします。次に変わったら、ここからの差を出します。" : done.to === "rejected" ? "理由と印は、設計のマーカー・レビューで見られます。" : ""}</p>
          <div className="apr-actions">
            <button type="button" className="btn btn-outline-secondary apr-btn" onClick={onClose} data-testid="apr-done-close">閉じる</button>
            {nextCount > 0 && onNext ? <button type="button" className="btn btn-primary apr-btn" onClick={onNext} data-testid="apr-next-item">次の {nextCount} 件へ</button>
              : <button type="button" className="btn btn-primary apr-btn" onClick={onHome}>ホームへ</button>}
          </div>
        </div>
      </div>
    );
  }

  const toggle = data.basis !== "none" ? (
    <div className="apr-seg" role="tablist" aria-label="見る版">
      <button type="button" role="tab" aria-selected={side === "before"} className={side === "before" ? "is-on" : ""} onClick={() => setSide("before")} data-testid="apr-side-before">前に承認した版</button>
      <button type="button" role="tab" aria-selected={side === "after"} className={side === "after" ? "is-on" : ""} onClick={() => setSide("after")} data-testid="apr-side-after">いまの版</button>
    </div>
  ) : null;

  const info = (
    <div className="apr-info">
      {data.request && <p className="apr-request" data-testid="apr-request"><b>{data.request.ai ? "AI" : data.request.by}</b> が承認を頼みました ({fmtDate(data.request.at)}){data.request.note ? <>: <q>{data.request.note}</q></> : null}</p>}
      {data.approved && <p className="apr-hint">前の承認: {data.approved.by} ・ {fmtDate(data.approved.at)}{data.basis === "backup" ? " (保存前の版から見つけた控え)" : ""}</p>}
      {data.basis === "none" && <p className="apr-nobase" data-testid="apr-no-snapshot"><i className="bi bi-info-circle" /> {data.message ?? "前の版は控えがありません"}。いまの版を見て、承認か差し戻しができます。</p>}
    </div>
  );

  const changeLines = (c: ApprovalChange) => (
    <ul className="apr-lines">
      {c.lines.slice(0, 6).map((l, i) => (
        <li key={i}>
          {c.lines.length > 1 || (l.label !== "足した" && l.label !== "消した") ? <span className="apr-line-label">{l.label}</span> : null}
          {l.before !== undefined && <del>{l.before}</del>}
          {l.after !== undefined ? <span className="apr-after">{l.after}</span> : l.before !== undefined ? <span className="apr-hint">(なくなりました)</span> : null}
        </li>
      ))}
      {c.lines.length > 6 && <li className="apr-hint">ほか {c.lines.length - 6} か所</li>}
    </ul>
  );

  const list = (
    <ol className="apr-list" data-testid="apr-change-list">
      {changes.map((c, i) => (
        <li key={c.no} className={`apr-item${i === cur ? " is-current" : ""}`} data-testid="apr-change">
          <button type="button" className="apr-item-btn" onClick={() => { setCur(i); if (mobile) setStep("diff"); }} aria-current={i === cur ? "true" : undefined}>
            <ChangeNo no={c.no} />
            <span className="apr-item-main"><b>{c.title}</b>{changeLines(c)}</span>
            {seen.has(c.no) && <small className="apr-seen">見た</small>}
          </button>
        </li>
      ))}
      {summary.truncated && <li className="apr-hint">変わった所が多いので、先頭だけを出しています。</li>}
    </ol>
  );

  const marksBlock = (
    <section className="apr-marks" aria-label="付けた印">
      <h3>付けた印</h3>
      {marks.length === 0 ? <p className="apr-hint">{markerType ? "印はありません。直してほしい所は、図の中を押して付けます。" : "この種類の設計には、印を付けられません。"}</p> : (
        <ul data-testid="apr-marks">{marks.map((m) => <li key={m.id}><b>{m.where}</b> <small>{m.kind === "question" ? "質問" : "直してほしい"}</small> {m.body}</li>)}</ul>
      )}
    </section>
  );

  const actions = (
    <div className="apr-decide" data-testid="apr-decide">
      {rejecting && (
        <div className="apr-reject">
          <label htmlFor="apr-reject-note">差し戻しの理由</label>
          <textarea id="apr-reject-note" className="form-control" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="例: 商品コードの桁は 20 のままにしてください" data-testid="apr-reject-note" />
        </div>
      )}
      <div className="apr-actions">
        {can("rejected") && (marks.length > 0
          ? <button type="button" className="btn btn-primary apr-btn" disabled={busy} onClick={rejectWithMarks} data-testid="apr-reject-marks">印を付けて戻す</button>
          : rejecting
            ? <button type="button" className="btn btn-outline-danger apr-btn" disabled={busy || !note.trim()} onClick={() => void go("rejected", note.trim())} data-testid="apr-reject-go">差し戻す</button>
            : <button type="button" className="btn btn-outline-secondary apr-btn" disabled={busy} onClick={() => setRejecting(true)} data-testid="apr-reject">差し戻す</button>)}
        {can("approved") && <button type="button" className={`btn ${marks.length > 0 ? "btn-outline-secondary" : "btn-primary"} apr-btn`} disabled={busy} onClick={() => void go("approved")} data-testid="apr-approve">承認する</button>}
        {can("review") && <button type="button" className="btn btn-primary apr-btn" disabled={busy} onClick={() => void go("review")} data-testid="apr-request-review">承認を依頼</button>}
      </div>
      {!can("approved") && !can("rejected") && !can("review") && <p className="apr-hint">{data.status === "approved" ? "承認済みで、承認のあとに変わっていません。" : "いまの状態では、ここから承認・差し戻しはできません。"}</p>}
    </div>
  );

  const pinSheet = pin && (
    <div className="apr-pin" role="group" aria-label="選んだ所に印を付ける" data-testid="apr-pin">
      <h3>選んだ所に印を付ける <small>{pin.label}</small></h3>
      <div className="apr-chips" role="radiogroup" aria-label="印の種類">
        <button type="button" role="radio" aria-checked={pinKind === "todo"} className={pinKind === "todo" ? "is-on" : ""} onClick={() => setPinKind("todo")}>直してほしい</button>
        <button type="button" role="radio" aria-checked={pinKind === "question"} className={pinKind === "question" ? "is-on" : ""} onClick={() => setPinKind("question")}>質問</button>
      </div>
      <textarea className="form-control" rows={2} value={pinText} onChange={(e) => setPinText(e.target.value)} placeholder="例: 桁は 20 のままにしてください" aria-label="印の文" data-testid="apr-pin-text" />
      <div className="apr-actions">
        <button type="button" className="btn btn-outline-secondary apr-btn" onClick={() => setPin(null)}>やめる</button>
        <button type="button" className="btn btn-primary apr-btn" disabled={busy || !pinText.trim()} onClick={() => void addMark()} data-testid="apr-pin-add">印を付ける</button>
      </div>
    </div>
  );

  const figure = <Figure kind={kind} doc={side === "before" ? data.before : data.after} changes={changes} side={side} current={current?.no ?? null} onPick={pick} />;
  const heading = <h3 className="apr-heading" data-testid="apr-heading">{changes.length > 0 ? `${changes.length} か所の変更を承認しますか` : data.basis === "none" ? "いまの版を確かめて、承認しますか" : "変わった所はありません"}</h3>;

  if (mobile) {
    if (step === "approve") {
      return (
        <div className="apr-root is-mobile" role="dialog" aria-label="承認の確認" data-testid="apr-root">
          {header}
          <div className="apr-scroll">
            {heading}
            {info}
            {list}
            {marksBlock}
            <section className="apr-marks"><h3>承認すると</h3><p className="apr-hint">この版が次の基準になります。</p></section>
          </div>
          <footer className="apr-foot">{actions}<button type="button" className="btn btn-link apr-back" onClick={() => setStep("diff")}>図に戻る</button></footer>
        </div>
      );
    }
    return (
      <div className="apr-root is-mobile" role="dialog" aria-label="承認の確認" data-testid="apr-root">
        {header}
        <div className="apr-scroll">
          {toggle}
          {data.basis === "none" && info}
          {figure}
        </div>
        <footer className="apr-foot">
          {pin ? pinSheet : (
            <>
              {current ? (
                <div className="apr-now" data-testid="apr-current"><ChangeNo no={current.no} /><div><b>{current.title}</b>{changeLines(current)}</div></div>
              ) : <p className="apr-hint">{data.basis === "none" ? "前の版は控えがありません。" : "変わった所はありません。"}図の中を押すと、印を付けられます。</p>}
              {marks.length > 0 && <p className="apr-hint" data-testid="apr-marks-count">印 {marks.length} 件</p>}
              <div className="apr-actions apr-nav">
                <button type="button" className="btn btn-outline-secondary apr-btn apr-btn-sq" disabled={cur === 0} onClick={() => setCur((n) => Math.max(0, n - 1))} aria-label="前の変更"><i className="bi bi-chevron-left" /></button>
                {cur < changes.length - 1
                  ? <button type="button" className="btn btn-primary apr-btn" onClick={() => setCur((n) => n + 1)} data-testid="apr-next">次の変更</button>
                  : null}
                <button type="button" className={`btn ${cur >= changes.length - 1 ? "btn-primary" : "btn-outline-secondary"} apr-btn`} onClick={() => setStep("approve")} data-testid="apr-to-approve">承認へ</button>
              </div>
            </>
          )}
        </footer>
      </div>
    );
  }

  return (
    <div className="apr-root" role="dialog" aria-label="承認の確認" data-testid="apr-root">
      {header}
      <div className="apr-body">
        <section className="apr-left" aria-label="図">
          {toggle}
          {figure}
        </section>
        <aside className="apr-right" aria-label="変わった所と承認">
          {heading}
          {info}
          {list}
          {pin ? pinSheet : marksBlock}
          {actions}
        </aside>
      </div>
    </div>
  );
}
