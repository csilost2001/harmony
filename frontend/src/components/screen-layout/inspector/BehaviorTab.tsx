/**
 * 右の詳細の「動き」(#1768 仕様 2.3)。
 *
 * - 1 つの項目が持つイベント (`events[]`) を、原本の順に**全部**並べる。名前を付けていない種類 (`click-create` など) も、消さず・隠さず、
 *   原本の値と「名前を付けていない種類」の札で出す。行を押すと、その下に欄が開く (種類・表示名・呼ぶ処理フロー・アクション・渡す値・
 *   終わったら・終わったあとにすること)
 * - ボタン: 頭に「押したとき」。イベントが無ければ「押したら移る画面」と「処理を呼ぶ…」、あれば処理と「終わったら」(部品の行き先。どのイベントの
 *   あとも同じ画面) (決まったこと 1)。リンク: 「押したら移る画面」だけ
 * - ボタン以外のイベントの「終わったら」は、呼んだアクションの画面遷移の工程で表す (読むだけ。処理フローの画面で開く)
 * - 終わったあとにすること (効果) は最初は畳む (決まったこと 2)
 * - 足したイベントの処理フローは、選ぶまで原本に書かない (スキーマで必須。空で足すと点検の誤りになる)【仮の決め】
 * - 一覧: 「行を選べる」「行のリンク」
 */
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  SCREEN_EVENT_KINDS, UNNAMED_EVENT_KIND_BADGE, describeScreenEvent, paramsForNewTarget, screenEventKindsToAdd,
  type LayoutComponentParam, type LayoutNode, type LayoutNodeProps,
} from "@harmony/shared";
import type { LocalId, ProcessFlowId, ScreenItem, ScreenItemEvent } from "../../../types/v3";
import type { CompletionContext, WorkspaceRefs } from "../../../utils/reference-completer/types";
import { ReferenceCompletionInput } from "../../common/ReferenceCompletionInput";
import { screenHierarchicalResolver } from "../../../utils/reference-completer/screenHierarchicalResolver";
import { thisResolver } from "../../../utils/reference-completer/thisResolver";
import { selfResolver } from "../../../utils/reference-completer/selfResolver";
import { convResolver } from "../../../utils/reference-completer/convResolver";
import { EventEffectsEditor } from "../../screen-items/EventEffectsEditor";
import { NavParamsEditor } from "../NavParamsEditor";
import { nextItemId } from "../layoutModel";
import { useWorkspacePath } from "../../../hooks/useWorkspacePath";
import { Row, TextInput } from "./inspectorFields";
import { isPlainEnter } from "../../../utils/imeKeys";
import { paramItemId, type ScreenRefs } from "./behaviorModel";

type Flow = WorkspaceRefs["processFlows"][number];
type Screen = { id: string; name: string; path?: string };

export interface BehaviorTabProps {
  node: LayoutNode;
  item: ScreenItem | undefined;
  items: ScreenItem[];
  editable: boolean;
  screens: Screen[];
  screenPath?: string;
  screenId?: string;
  refs: ScreenRefs;
  onNodeChange: (fn: (n: LayoutNode) => LayoutNode, commit: boolean) => void;
  onItemChange: (itemId: string, fn: (i: ScreenItem) => ScreenItem, commit: boolean) => void;
  /** 項目が無いボタンに項目を足し、部品に割り当てる (「処理を呼ぶ…」) */
  onAddItemToNode: (item: ScreenItem) => void;
  setProp: <K extends keyof LayoutNodeProps>(k: K, v: LayoutNodeProps[K] | undefined, commit?: boolean) => void;
  onCommit: () => void;
  /** 開いているイベントの行 (添字) */
  openEvent: number | null;
  setOpenEvent: (i: number | null) => void;
  /** ほかの項目の欄へ移る (「列を選ぶ」: その項目の「データ」の値の出所と保存先) */
  onGotoItemField: (itemId: string, field: string) => void;
  paramChips?: LayoutComponentParam[];
}

const navItems = (items: ScreenItem[]) => items.map((i) => ({ id: i.id as string, label: i.label as string | undefined, selectable: i.presentation?.selection === "single" }));

export function BehaviorTab(props: BehaviorTabProps) {
  const { node, item, editable } = props;
  const isButton = node.type === "button";
  const isLink = node.type === "link";
  const events = item?.events ?? [];
  return (
    <>
      {(isButton || isLink) && <PressSection {...props} events={events} />}
      {item && !isButton && <EventList {...props} item={item} events={events} />}
      {node.type === "table" && item && <RowNavEditor item={item} editable={editable} onItemChange={(fn, c) => props.onItemChange(item.id as string, fn, c)} screens={props.screens} screenPath={props.screenPath} allItems={props.items} />}
    </>
  );
}

/** ボタン・リンクの「押したとき」(決まったこと 1) */
function PressSection(props: BehaviorTabProps & { events: ScreenItemEvent[] }) {
  const { node, item, items, editable, events, setProp, onNodeChange, screens, paramChips } = props;
  const p = node.props ?? {};
  const isButton = node.type === "button";
  const hasEvents = isButton && events.length > 0;
  const [calling, setCalling] = useState(false);
  const selectTarget = (next: string | undefined) => {
    // 行き先を替えたら、前の行き先の道の引数を落とす。行き先を外したら引数も消す (#1650)
    const pathOf = (id: string | undefined) => screens.find((s) => s.id === id)?.path;
    onNodeChange((n) => {
      const np = { ...(n.props ?? {}) };
      if (next) np.screenRef = next; else delete np.screenRef;
      const params = paramsForNewTarget(n.props?.params, pathOf(n.props?.screenRef), pathOf(next), !!next);
      if (params) np.params = params; else delete np.params;
      return { ...n, props: np };
    }, true);
  };
  const legacyBoth = hasEvents && !!p.screenRef;
  return (
    <section className="sld-behavior-press" data-testid="detail-press">
      <h2 className="sld-group-title">押したとき</h2>
      {hasEvents && <EventList {...props} item={item!} events={events} press />}
      {isButton && !hasEvents && (calling || !editable ? null : (
        <button type="button" className="sld-btn" data-testid="detail-call-flow" onClick={() => setCalling(true)}
          title="押したときに処理フローを呼びます。ボタンに画面項目が無ければ、表示文言から項目を作ります">
          <i className="bi bi-lightning" /> 処理を呼ぶ…
        </button>
      ))}
      {isButton && !hasEvents && calling && (
        <NewEventEditor {...props} kind="click" onCancel={() => setCalling(false)} onAdded={(i) => { setCalling(false); props.setOpenEvent(i); }}
          addEvent={(ev) => {
            if (item) { props.onItemChange(item.id as string, (i) => ({ ...i, events: [...(i.events ?? []), ev] }), true); return item.events?.length ?? 0; }
            // 項目の無いボタン: 表示文言から項目を作り (部品の ID と同じ ID を基本にする)、イベントといっしょに 1 回で足す (元に戻すも 1 回)
            const id = !items.some((i) => i.id === node.id) ? node.id : nextItemId(items, node.id);
            props.onAddItemToNode({ id: id as ScreenItem["id"], label: (p.label ?? "") as ScreenItem["label"], type: "string", events: [ev] } as ScreenItem);
            return 0;
          }} />
      )}
      <Row label={hasEvents ? "終わったら" : "押したら移る画面"} htmlFor="sld-screen" field="screenRef"
        hint={hasEvents ? (events.length > 1 ? "どのイベントのあとも、この画面へ移ります。イベントごとに変えるときは、処理フローの画面遷移の工程で書きます。" : "処理が成功して終わったあとに移る画面です。失敗したときは移りません。") : undefined}>
        <select id="sld-screen" className="sld-input" value={p.screenRef ?? ""} disabled={!editable} onChange={(e) => selectTarget(e.target.value || undefined)} data-testid="detail-screen-ref">
          <option value="">{hasEvents ? "（この画面のまま）" : "（なし）"}</option>
          {(paramChips ?? []).filter((q) => q.kind === "screen").map((q) => <option key={`{{${q.id}}}`} value={`{{${q.id}}}`}>差し込み口: {q.label}</option>)}
          {screens.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          {p.screenRef && !p.screenRef.startsWith("{{") && !screens.some((s) => s.id === p.screenRef) && <option value={p.screenRef}>{p.screenRef} (見つかりません)</option>}
        </select>
      </Row>
      {legacyBoth && (
        <p className="sld-hint" data-testid="detail-legacy-both">前の版では、この行き先の意味が決まっていませんでした。いまは処理が成功したあとに移ると読みます。押す前に移したかったのなら、イベントを外して「押したら移る画面」にします。</p>
      )}
      {p.screenRef && !p.screenRef.startsWith("{{") && (
        <div data-detail-field="params">
          <NavParamsEditor idPrefix="layout-link" targetPath={screens.find((s) => s.id === p.screenRef)?.path} screenPath={props.screenPath}
            params={p.params} editable={editable} items={navItems(items)} onChange={(v, commit) => setProp("params", v, commit)} />
        </div>
      )}
      {node.type === "link" && <p className="sld-hint">リンクは画面を移るだけです。処理を呼ぶときは、ボタンの「リンク風」(見た目の強調) を使います。</p>}
    </section>
  );
}

/** イベントの一覧 (2.3.1)。press = ボタンの「押したとき」の中 (行き先は区画の「終わったら」) */
function EventList(props: BehaviorTabProps & { item: ScreenItem; events: ScreenItemEvent[]; press?: boolean }) {
  const { node, item, events, editable, openEvent, setOpenEvent, press } = props;
  const [adding, setAdding] = useState<string | null>(null);
  const [otherKind, setOtherKind] = useState("");
  const otherTaken = !!otherKind.trim() && events.some((e) => e.id === otherKind.trim());
  const candidates = useMemo(() => screenEventKindsToAdd({
    nodeType: node.type, direction: item.direction, hasOptions: (item.options ?? []).length > 0, existing: events.map((e) => e.id),
  }), [node.type, item.direction, item.options, events]);
  return (
    <div className="sld-events" data-detail-field="events" data-testid="detail-events">
      {!press && <h2 className="sld-group-title">イベント ({events.length})</h2>}
      {events.length === 0 && !adding && !press && <p className="sld-hint">イベントはまだありません。「イベントを足す」で、値が変わったときなどに呼ぶ処理を決めます。</p>}
      {events.map((ev, k) => (
        <EventRow key={k} {...props} ev={ev} index={k} open={openEvent === k} onToggle={() => setOpenEvent(openEvent === k ? null : k)} />
      ))}
      {adding !== null && (
        <NewEventEditor {...props} kind={adding} onCancel={() => setAdding(null)} onAdded={(i) => { setAdding(null); setOpenEvent(i); }}
          addEvent={(ev) => { props.onItemChange(item.id as string, (i) => ({ ...i, events: [...(i.events ?? []), ev] }), true); return events.length; }} />
      )}
      {editable && adding === null && (
        <div className="sld-row sld-row-inline" data-testid="detail-add-event">
          <select className="sld-input" aria-label="イベントを足す" value="" data-testid="detail-add-event-kind"
            onChange={(e) => { const v = e.target.value; if (v === "__other") setAdding(""); else if (v) setAdding(v); }}>
            <option value="">＋ イベントを足す…</option>
            {candidates.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
            <option value="__other">ほかの名前…</option>
          </select>
        </div>
      )}
      {adding === "" && (
        <Row label="種類の名前 (原本の値)" htmlFor="sld-event-other">
          <input id="sld-event-other" className="sld-input sld-mono" value={otherKind} placeholder="例: click-create" data-testid="detail-add-event-other"
            aria-invalid={otherTaken || undefined} aria-describedby={otherTaken ? "sld-event-other-error" : undefined}
            onChange={(e) => setOtherKind(e.target.value)}
            onKeyDown={(e) => {
              if (!isPlainEnter(e) || !otherKind.trim()) return;
              // 同じ項目に同じ種類は足さない (名前を付けた種類と同じ決まり。種類で探す飛び先も、最初の 1 つにしか届かないため)
              if (otherTaken) return;
              setAdding(otherKind.trim()); setOtherKind("");
            }} />
          {otherTaken && <p className="sld-hint sld-hint-error" id="sld-event-other-error" role="alert" data-testid="detail-add-event-other-error">この項目には、種類「{otherKind.trim()}」のイベントがもうあります。開いて直すか、別の名前にしてください</p>}
          <p className="sld-hint">打って Enter で決めます。同じ項目に同じ種類は足せません。</p>
        </Row>
      )}
    </div>
  );
}

function flowOf(refs: ScreenRefs, id: string | undefined): Flow | undefined { return id ? refs.workspace.processFlows.find((f) => f.id === id) : undefined; }

function eventSummary(refs: ScreenRefs, ev: ScreenItemEvent): string {
  const f = flowOf(refs, ev.handlerFlowId);
  if (!ev.handlerFlowId) return "処理フローを選んでいません";
  const a = f?.actions?.find((x) => x.id === ev.handlerActionId) ?? (!ev.handlerActionId && f?.actions?.length === 1 ? f.actions[0] : undefined);
  return `${f?.name ?? ev.handlerFlowId}${a ? ` › ${a.name ?? a.id}` : ev.handlerActionId ? ` › ${ev.handlerActionId}` : ""}`;
}

/** イベント 1 行 (閉じているときは「種類 → 処理フロー › アクション」、開くと欄) */
function EventRow(props: BehaviorTabProps & { item: ScreenItem; ev: ScreenItemEvent; index: number; open: boolean; onToggle: () => void; press?: boolean }) {
  const { item, ev, index, open, onToggle, editable, refs, press } = props;
  const d = describeScreenEvent(ev);
  const itemId = item.id as string;
  const update = (patch: Partial<ScreenItemEvent>, commit = true) =>
    props.onItemChange(itemId, (i) => ({ ...i, events: (i.events ?? []).map((e, k) => (k === index ? stripEmpty({ ...e, ...patch }) : e)) }), commit);
  const remove = () => props.onItemChange(itemId, (i) => { const n = { ...i }; const evs = (i.events ?? []).filter((_, k) => k !== index); if (evs.length) n.events = evs; else delete n.events; return n; }, true);
  return (
    <div className={`sld-event${open ? " is-open" : ""}`} data-event-index={index} data-event-kind={d.kind} data-testid={`detail-event-${index}`}>
      <button type="button" className="sld-event-head" aria-expanded={open} onClick={onToggle} data-testid={`detail-event-head-${index}`}>
        <i className={`bi ${open ? "bi-chevron-down" : "bi-chevron-right"}`} aria-hidden="true" />
        <span className="sld-event-kind">{d.title}</span>
        {!d.named && <span className="sld-badge" title="この種類には画面の名前を付けていません。原本の値のまま出しています (消えません)">{UNNAMED_EVENT_KIND_BADGE}</span>}
        <span className="sld-event-to">→ {eventSummary(refs, ev)}</span>
      </button>
      {open && (
        <div className="sld-event-body">
          <EventFields {...props} ev={ev} update={update} />
          {!press && <AfterSection refs={refs} ev={ev} />}
          <details className="sld-effects-fold" data-detail-field="effects">
            <summary data-testid={`detail-effects-${index}`}>終わったあとにすること ({(ev.effects ?? []).length})</summary>
            <EventEffectsEditor effects={ev.effects ?? []} onChange={(next) => update({ effects: next }, false)} commit={props.onCommit} isReadonly={!editable}
              completionCtx={completionCtx(props, itemId)} title="終わったあとにすること" />
            <p className="sld-hint">呼んだ処理が終わったあとに、並んだ順に行います。</p>
          </details>
          {editable && (
            <button type="button" className="sld-btn sld-btn-danger" onClick={remove} data-testid={`detail-event-remove-${index}`}>
              <i className="bi bi-x" /> このイベントを外す
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const stripEmpty = (e: ScreenItemEvent): ScreenItemEvent => {
  const n = { ...e } as Record<string, unknown>;
  for (const k of ["label", "handlerActionId", "argumentMapping", "effects"]) if (n[k] === undefined || n[k] === "") delete n[k];
  return n as unknown as ScreenItemEvent;
};

function completionCtx(props: BehaviorTabProps, itemId: string): CompletionContext {
  return {
    workspace: props.refs.workspace,
    conventions: props.refs.conventions,
    currentScreenId: props.screenId,
    currentScreenItems: props.items.map((it) => ({ id: it.id, label: it.label, selectable: it.presentation?.selection === "single" })),
    currentDocumentKind: "screen",
    currentSelfRef: { kind: "screenItem", id: itemId },
    genericDefinitionsByKind: props.refs.genericDefinitionsByKind,
  } as CompletionContext;
}

/** 種類・表示名・呼ぶ処理フロー・アクション・渡す値 */
function EventFields(props: BehaviorTabProps & { item: ScreenItem; ev: ScreenItemEvent; index: number; update: (p: Partial<ScreenItemEvent>, commit?: boolean) => void }) {
  const { item, ev, index, editable, refs, update, items, onCommit } = props;
  const flows = refs.workspace.processFlows;
  const flow = flowOf(refs, ev.handlerFlowId);
  const action = flow?.actions?.find((a) => a.id === ev.handlerActionId) ?? (!ev.handlerActionId && flow?.actions?.length === 1 ? flow.actions[0] : undefined);
  const d = describeScreenEvent(ev);
  const others = new Set((item.events ?? []).filter((_, k) => k !== index).map((e) => e.id));
  const kinds = SCREEN_EVENT_KINDS.filter((k) => !others.has(k.id) || k.id === ev.id);
  const mapping = (ev.argumentMapping ?? {}) as Record<string, string>;
  const inputs = action?.inputs ?? [];
  const extraKeys = Object.keys(mapping).filter((k) => !inputs.some((x) => x.name === k));
  const setArg = (name: string, value: string | undefined, commit: boolean) => {
    const next = { ...mapping };
    if (value === undefined) delete next[name]; else next[name] = value;
    update({ argumentMapping: (Object.keys(next).length ? next : undefined) as ScreenItemEvent["argumentMapping"] }, commit);
  };
  const [newArg, setNewArg] = useState("");
  const id = `sld-ev${index}`;
  return (
    <>
      <div className="sld-row-2">
        <Row label="イベントの種類" htmlFor={`${id}-kind`} field="eventKind" keyName="id">
          <select id={`${id}-kind`} className="sld-input" value={ev.id} disabled={!editable} data-testid={`detail-event-kind-${index}`}
            onChange={(e) => update({ id: e.target.value })}>
            {!d.named && <option value={ev.id}>{d.kindName} ({UNNAMED_EVENT_KIND_BADGE})</option>}
            {kinds.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
          </select>
        </Row>
        <Row label="表示名" htmlFor={`${id}-label`} field="eventLabel" keyName="label">
          <TextInput id={`${id}-label`} value={ev.label ?? ""} disabled={!editable} placeholder="例: 在庫照会" onLive={(v) => update({ label: v || undefined }, false)} onDone={onCommit} />
        </Row>
      </div>
      <Row label="呼ぶ処理フロー" htmlFor={`${id}-flow`} field="handlerFlowId" keyName="handlerFlowId">
        <select id={`${id}-flow`} className="sld-input" value={ev.handlerFlowId ?? ""} disabled={!editable} data-testid={`detail-event-flow-${index}`}
          onChange={(e) => update({ handlerFlowId: e.target.value as ProcessFlowId, handlerActionId: undefined })}>
          {!ev.handlerFlowId && <option value="">（選ぶ）</option>}
          {flows.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          {ev.handlerFlowId && !flow && <option value={ev.handlerFlowId}>{ev.handlerFlowId} (見つかりません)</option>}
        </select>
      </Row>
      <Row label="アクション" htmlFor={`${id}-action`} field="handlerActionId" keyName="handlerActionId">
        <select id={`${id}-action`} className="sld-input" value={ev.handlerActionId ?? ""} disabled={!editable || !flow} data-testid={`detail-event-action-${index}`}
          onChange={(e) => update({ handlerActionId: (e.target.value || undefined) as LocalId | undefined })}>
          <option value="">{(flow?.actions?.length ?? 0) > 1 ? "（決めていない。どれか決まりません）" : "（最初のアクション）"}</option>
          {(flow?.actions ?? []).map((a) => <option key={a.id} value={a.id}>{a.name ?? a.id}</option>)}
          {ev.handlerActionId && flow && !flow.actions?.some((a) => a.id === ev.handlerActionId) && <option value={ev.handlerActionId}>{ev.handlerActionId} (見つかりません)</option>}
        </select>
      </Row>
      <div className="sld-row" data-detail-field="argumentMapping" data-testid={`detail-event-args-${index}`}>
        <span className="sld-field-label">渡す値 (処理の入力 ← 画面の値)</span>
        {inputs.length === 0 && extraKeys.length === 0 && <p className="sld-hint">{action ? "この処理には入力がありません。" : "アクションを選ぶと、処理の入力が並びます。"}</p>}
        {[...inputs.map((x) => ({ name: x.name, label: x.label, known: true })), ...extraKeys.map((k) => ({ name: k, label: undefined, known: false }))].map(({ name, label, known }) => {
          const value = mapping[name] ?? "";
          const sameId = items.find((it) => it.id === name);
          const srcId = paramItemId(value, props.screenId);
          const src = srcId ? items.find((it) => it.id === srcId) : undefined;
          const unbound = src && (src.direction ?? "in") !== "out" && src.binding?.kind !== "tableColumn";
          return (
            <div key={name} className="sld-param-row sld-arg-row" data-testid={`detail-arg-${name}`}>
              <span className="sld-param-name" title={label ? `${label} (${name})` : name}>{label ?? name}{!known && <span className="sld-badge" title="アクションの入力に無い名前です (消さずに残しています)">入力に無い</span>}</span>
              <ReferenceCompletionInput value={value} disabled={!editable} className="sld-input sld-mono"
                onValueChange={(v) => setArg(name, v === "" && known ? undefined : v, false)} onCommit={onCommit}
                resolvers={[screenHierarchicalResolver, thisResolver, selfResolver, convResolver]} ctx={completionCtx(props, item.id as string)}
                placeholder={sameId ? `候補: ${sameId.label || sameId.id}` : "例: @screen.<項目 ID>"} />
              <span className="sld-arg-tools">
                {!value && sameId && editable && (
                  <button type="button" className="sld-chip" data-testid={`detail-arg-candidate-${name}`} title="同じ ID の画面項目を渡します (押したときだけ書きます)"
                    onClick={() => setArg(name, `@screen.${props.screenId ? `${props.screenId}.item.` : ""}${name}`, true)}>候補: {sameId.label || sameId.id}</button>
                )}
                {unbound && (
                  <button type="button" className="sld-link-btn" data-testid={`detail-arg-goto-column-${src!.id}`} title={`「${src!.label || src!.id}」の値の出所と保存先 (テーブルの列) を選びます`}
                    onClick={() => props.onGotoItemField(src!.id as string, "binding")}>列を選ぶ</button>
                )}
                {!known && editable && <button type="button" className="sld-icon-btn danger" title="この受け渡しを消す" onClick={() => setArg(name, undefined, true)}><i className="bi bi-x" /></button>}
              </span>
            </div>
          );
        })}
        {editable && (
          <div className="sld-row-inline">
            <input className="sld-input sld-mono" value={newArg} placeholder="例: storeCode (入力に無い名前を足す)" aria-label="渡す値の名前を足す" onChange={(e) => setNewArg(e.target.value)}
              onKeyDown={(e) => { if (isPlainEnter(e) && newArg.trim() && !(newArg.trim() in mapping)) { setArg(newArg.trim(), "", true); setNewArg(""); } }} />
          </div>
        )}
      </div>
    </>
  );
}

/** ボタン以外のイベントの「終わったら」: 呼んだアクションの画面遷移の工程 (読むだけ。仕様 2.3.3) */
function AfterSection({ refs, ev }: { refs: ScreenRefs; ev: ScreenItemEvent }) {
  const navigate = useNavigate();
  const { wsPath } = useWorkspacePath();
  const flow = flowOf(refs, ev.handlerFlowId);
  const action = flow?.actions?.find((a) => a.id === ev.handlerActionId) ?? (!ev.handlerActionId ? flow?.actions?.[0] : undefined);
  const name = (id: string) => refs.screens.find((s) => s.id === id)?.name ?? id;
  const t = action?.transitions;
  const text = !flow ? "処理フローを選ぶと、移る画面が分かります"
    : t?.sure.length ? `処理フロー「${flow.name}」› アクション「${action?.name ?? action?.id}」の工程で、画面「${name(t.sure[0])}」へ移ります`
      : t?.maybe.length ? `処理フロー「${flow.name}」の道によって、画面「${t.maybe.map(name).join("」「")}」へ移ります (移らない道もあります)`
        : "移らない (この画面のまま)";
  return (
    <div className="sld-row" data-detail-field="after" data-testid="detail-event-after">
      <span className="sld-field-label">終わったら</span>
      <p className="sld-hint">{text}</p>
      {flow && (
        <button type="button" className="sld-link-btn" onClick={() => navigate(wsPath(`/process-flow/edit/${encodeURIComponent(flow.id)}`))}>
          {t?.sure.length || t?.maybe.length ? "処理フローで開く" : "処理フローに画面遷移の工程を足す (処理フローの画面で)"}
        </button>
      )}
    </div>
  );
}

/** 足すイベント (処理フローを選ぶまで原本に書かない) */
function NewEventEditor(props: BehaviorTabProps & { kind: string; onCancel: () => void; onAdded: (index: number) => void; addEvent: (ev: ScreenItemEvent) => number }) {
  const { kind, refs, editable } = props;
  const d = describeScreenEvent({ id: kind });
  if (!kind) return null;
  return (
    <div className="sld-event is-open is-new" data-testid="detail-event-new">
      <div className="sld-event-head is-static"><span className="sld-event-kind">{d.title}</span>{!d.named && <span className="sld-badge">{UNNAMED_EVENT_KIND_BADGE}</span>}<span className="sld-event-to">→ 処理フローを選ぶと足します</span></div>
      <div className="sld-event-body">
        <Row label="呼ぶ処理フロー" htmlFor="sld-new-event-flow" field="handlerFlowId">
          <select id="sld-new-event-flow" className="sld-input" value="" disabled={!editable} data-testid="detail-new-event-flow"
            onChange={(e) => {
              const flowId = e.target.value;
              if (!flowId) return;
              props.onAdded(props.addEvent({ id: kind, handlerFlowId: flowId as ProcessFlowId } as ScreenItemEvent));
            }}>
            <option value="">（選ぶ）</option>
            {refs.workspace.processFlows.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </Row>
        <button type="button" className="sld-btn" onClick={props.onCancel}>やめる</button>
      </div>
    </div>
  );
}

/** 一覧の行の選択と行のリンク (#1650。presentation.selection / rowLink) */
function RowNavEditor({ item, editable, onItemChange, screens, screenPath, allItems }: {
  item: ScreenItem; editable: boolean; onItemChange: (fn: (i: ScreenItem) => ScreenItem, commit: boolean) => void; screens: Screen[]; screenPath?: string; allItems: ScreenItem[];
}) {
  const pr = item.presentation;
  const setPr = (fn: (p: NonNullable<ScreenItem["presentation"]>) => NonNullable<ScreenItem["presentation"]>, commit = true) =>
    onItemChange((i) => ({ ...i, presentation: fn({ ...(i.presentation ?? { kind: "table" }), kind: i.presentation?.kind ?? "table" }) }), commit);
  const rl = pr?.rowLink;
  const cols = pr?.columns ?? [];
  return (
    <section className="sld-behavior-rows">
      <h2 className="sld-group-title">行を押したとき</h2>
      <div className="sld-checks" data-detail-field="selection">
        <label title={`1 行を選べるようにします。同じ画面のボタンのイベントでは @this.item.${item.id}.selectedRow.<道> で、この一覧で選んだ行の値を渡せます`}>
          <input type="checkbox" checked={pr?.selection === "single"} disabled={!editable} data-testid="layout-row-selection"
            onChange={(e) => setPr((p) => { const n = { ...p }; if (e.target.checked) n.selection = "single"; else delete n.selection; return n; })} /> 行を選べる (ボタンから選んだ行の値を渡せる)
        </label>
      </div>
      <Row label="行のリンク (行き先の画面)" htmlFor="sld-row-link" field="rowLink">
        <select id="sld-row-link" className="sld-input" value={rl?.screenRef ?? ""} disabled={!editable} data-testid="layout-row-link"
          onChange={(e) => setPr((p) => {
            const n = { ...p };
            if (!e.target.value) { delete n.rowLink; return n; }
            // 行き先を替えたら、前の行き先の道の引数を落とす (#1650)
            const pathOf = (id: string | undefined) => screens.find((s) => s.id === id)?.path;
            const params = paramsForNewTarget(p.rowLink?.params, pathOf(p.rowLink?.screenRef), pathOf(e.target.value), true);
            n.rowLink = { screenRef: e.target.value, ...(params ? { params } : {}), ...(p.rowLink?.column ? { column: p.rowLink.column } : {}) } as NonNullable<typeof p.rowLink>;
            return n;
          })}>
          <option value="">（なし）</option>
          {screens.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </Row>
      {rl && (
        <>
          {cols.length > 0 && (
            <Row label="リンクにする列" htmlFor="sld-row-link-col">
              <select id="sld-row-link-col" className="sld-input" value={rl.column ?? ""} disabled={!editable} data-testid="layout-row-link-column"
                onChange={(e) => setPr((p) => { const r = { ...p.rowLink! }; if (e.target.value) r.column = e.target.value; else delete r.column; return { ...p, rowLink: r }; })}>
                <option value="">（行全体）</option>
                {cols.map((c) => <option key={c.id} value={c.id}>{(c.label as string) || c.id}</option>)}
              </select>
            </Row>
          )}
          <NavParamsEditor idPrefix="layout-row-link" forRow targetPath={screens.find((s) => s.id === rl.screenRef)?.path} screenPath={screenPath}
            params={rl.params} editable={editable} items={navItems(allItems)}
            onChange={(v, commit) => setPr((p) => { const r = { ...p.rowLink! }; if (v) r.params = v; else delete r.params; return { ...p, rowLink: r }; }, commit)} />
        </>
      )}
    </section>
  );
}

