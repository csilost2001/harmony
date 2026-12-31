import { useMemo, useState } from "react";
import { useAfterUpdate } from "../../hooks/useAfterUpdate";
import type {
  Table,
  Constraint,
  UniqueConstraint,
  CheckConstraint,
  ForeignKeyConstraint,
  ExclusionConstraint,
  ExclusionElement,
  FkAction,
  LocalId,
  TableId,
} from "../../types/v3";
import { addConstraint, removeConstraint } from "../../store/tableStore";
import { isValidEntityId } from "../../utils/entityIdValidation";
import { EmptyState } from "../common/EmptyState";
import { suggestForeignKeys, type FkSuggestion } from "../../utils/fkSuggestion";
import { SearchableSelect } from "../common/SearchableSelect";
import { EXCLUSION_OPERATORS } from "@harmony/shared";

/** 排他制約の演算子の読み方 (#1846) */
const EXCLUSION_OPERATOR_LABELS: Record<string, string> = {
  "=": "= (同じ値)", "<>": "<> (違う値)", "!=": "!= (違う値)", "&&": "&& (範囲が重なる)", "-|-": "-|- (範囲が隣り合う)", "~=": "~= (同じ形)",
};

/** 期間の範囲を作る関数 (開始・終了の列の型で決める。日付は daterange、時刻つきは tsrange、数は numrange) */
export function rangeFunctionFor(dataType: string | undefined): string {
  const t = String(dataType ?? "").toUpperCase();
  if (t === "DATE") return "daterange";
  if (t.startsWith("TIMESTAMP") || t === "DATETIME") return "tsrange";
  if (t === "INTEGER" || t === "SMALLINT") return "int4range";
  if (t === "BIGINT") return "int8range";
  return t === "DECIMAL" || t === "FLOAT" ? "numrange" : "daterange";
}

const FK_ACTIONS: FkAction[] = ["cascade", "setNull", "setDefault", "restrict", "noAction"];
const FK_ACTION_LABELS: Record<FkAction, string> = {
  cascade: "CASCADE",
  setNull: "SET NULL",
  setDefault: "SET DEFAULT",
  restrict: "RESTRICT",
  noAction: "NO ACTION",
};

interface Props {
  table: Table;
  update: (fn: (t: Table) => void) => void;
  allTables: Table[];
}

type ConstraintKind = "unique" | "check" | "foreignKey" | "exclusion";

export function ConstraintsTab({ table, update, allTables }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const afterUpdate = useAfterUpdate();
  const [addMenuOpen, setAddMenuOpen] = useState(false);

  const constraints = table.constraints ?? [];

  const handleAdd = (kind: ConstraintKind) => {
    setAddMenuOpen(false);
    // 開くのは、更新関数の中で実際に振られた ID で、描画のあとに行う (更新関数は遅れて呼ばれることがある。#1627)
    update((t) => {
      const newId = addConstraint(t, buildDefault(kind)).id;
      afterUpdate(() => setEditingId(newId));
    });
  };

  // 外部キーの候補 (カラム名とテーブル名の対応から)。1 クリックで外部キー制約にする
  const fkSuggestions = useMemo(() => suggestForeignKeys(table, allTables), [table, allTables]);
  const handleAddSuggested = (s: FkSuggestion) => {
    update((t) => {
      addConstraint(t, {
        kind: "foreignKey",
        columnIds: [s.column.id],
        referencedTableId: s.refTable.id,
        referencedColumnIds: [s.refColumn.id],
      } as Omit<ForeignKeyConstraint, "id">);
    });
  };

  const handleDelete = (id: string) => {
    update((t) => removeConstraint(t, id));
    if (editingId === id) setEditingId(null);
  };

  /**
   * 編集中の制約が schema 必須フィールドを満たしているか判定。
   * - unique: columnIds が 1 件以上
   * - check: expression が空でない
   * - foreignKey: referencedTableId が EntityId 形式 (kebab-case) + columnIds / referencedColumnIds が 1 件以上
   */
  const isConstraintValid = (c: Constraint): boolean => {
    if (c.kind === "primaryKey") return c.columnIds.length > 0;
    if (c.kind === "unique") return c.columnIds.length > 0;
    if (c.kind === "check") return c.expression.trim().length > 0;
    if (c.kind === "exclusion") return c.elements.length > 0 && c.elements.every((e) => !!e.operator && (!!e.columnId || !!e.expression?.trim()));
    // foreignKey — referencedTableId は kebab-case EntityId 必須 (#1338 / I-7 Round 8)
    return c.columnIds.length > 0
      && isValidEntityId(c.referencedTableId)
      && c.referencedColumnIds.length > 0;
  };

  /** 編集を閉じる際、必須フィールドが空のままなら制約を自動削除 (#557 M-3 対応)。 */
  const handleCloseEditor = (id: string) => {
    const cur = (table.constraints ?? []).find((x) => x.id === id);
    // 排他制約: 空の要素 (列も式も無い) だけを外す。制約ごと消すのは、要素が 1 つも残らないときだけ (#1846)
    if (cur?.kind === "exclusion") {
      const filled = cur.elements.filter((e) => !!e.operator && (!!e.columnId || !!e.expression?.trim()));
      if (filled.length === 0) update((t) => removeConstraint(t, id));
      else if (filled.length !== cur.elements.length) update((t) => { const c = (t.constraints ?? []).find((x) => x.id === id); if (c && c.kind === "exclusion") c.elements = c.elements.filter((e) => !!e.operator && (!!e.columnId || !!e.expression?.trim())); });
      setEditingId(null);
      return;
    }
    const c = cur;
    if (c && !isConstraintValid(c)) {
      update((t) => removeConstraint(t, id));
    }
    setEditingId(null);
  };

  const handleUpdate = (id: string, patch: Partial<Constraint>) => {
    update((t) => {
      const c = (t.constraints ?? []).find((x) => x.id === id);
      if (c) Object.assign(c, patch);
    });
  };

  return (
    <div className="constraints-tab">
      <div className="constraints-toolbar">
        <span className="constraints-count">
          {constraints.length === 0
            ? "制約がまだありません"
            : `${constraints.length} 件`}
        </span>
        <div className="constraints-add-wrap">
          <button
            className="tbl-btn tbl-btn-primary"
            onClick={() => setAddMenuOpen((v) => !v)}
          >
            <i className="bi bi-plus-lg" /> 制約を追加
            <i className="bi bi-chevron-down" style={{ marginLeft: 4, fontSize: 11 }} />
          </button>
          {addMenuOpen && (
            <div className="constraints-add-menu" onMouseLeave={() => setAddMenuOpen(false)}>
              <button onClick={() => handleAdd("unique")}>
                <i className="bi bi-check2-square" /> UNIQUE
              </button>
              <button onClick={() => handleAdd("check")}>
                <i className="bi bi-shield-check" /> CHECK
              </button>
              <button onClick={() => handleAdd("foreignKey")}>
                <i className="bi bi-link-45deg" /> FOREIGN KEY
              </button>
              <button onClick={() => handleAdd("exclusion")} data-testid="constraint-add-exclusion">
                <i className="bi bi-calendar-x" /> 排他制約 (期間の重なりを断る。PostgreSQL)
              </button>
            </div>
          )}
        </div>
      </div>

      {fkSuggestions.length > 0 && (
        <div className="constraints-suggest" data-testid="fk-suggestions">
          <div className="constraints-suggest-title"><i className="bi bi-stars" /> 外部キーの候補 (カラム名とテーブル名からの推測です。内容を確かめて追加してください)</div>
          {fkSuggestions.map((s) => (
            <div key={s.column.id} className="constraints-suggest-row">
              <code>{table.physicalName}.{s.column.physicalName}</code>
              <i className="bi bi-arrow-right" />
              <code>{s.refTable.physicalName}.{s.refColumn.physicalName}</code>
              <span className="constraints-suggest-reason">{s.reason}{s.confidence === "high" ? "" : " (確度: 中)"}</span>
              <button className="tbl-btn tbl-btn-sm" onClick={() => handleAddSuggested(s)} data-testid={`fk-suggest-add-${s.column.physicalName}`}>
                <i className="bi bi-plus-lg" /> 外部キーにする
              </button>
            </div>
          ))}
        </div>
      )}

      {constraints.length === 0 ? (
        <div className="constraints-empty">
          <EmptyState compact noun="制約" icon="bi-shield-check" testId="constraints-empty-state"
            hint={<>右上の「制約を追加」から足します。制約は DDL プレビューに <code>ALTER TABLE ... ADD CONSTRAINT</code> として出力されます。</>} />
        </div>
      ) : (
        <div className="constraints-list">
          {constraints.map((c) =>
            editingId === c.id ? (
              <ConstraintEditor
                key={c.id}
                constraint={c}
                table={table}
                allTables={allTables}
                onUpdate={(patch) => handleUpdate(c.id, patch)}
                onClose={() => handleCloseEditor(c.id)}
                onDelete={() => handleDelete(c.id)}
              />
            ) : (
              <ConstraintRow
                key={c.id}
                constraint={c}
                table={table}
                allTables={allTables}
                onEdit={() => setEditingId(c.id)}
                onDelete={() => handleDelete(c.id)}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}

// ── 一覧行（折りたたみ状態） ─────────────────────────────────────────────────

function ConstraintRow({
  constraint, table, allTables, onEdit, onDelete,
}: {
  constraint: Constraint;
  table: Table;
  allTables: Table[];
  onEdit: () => void;
  onDelete: () => void;
}) {
  const badge = kindBadge(constraint.kind);
  const summary = constraintSummary(constraint, table, allTables);

  return (
    <div className="constraint-row" data-deeplink={`constraint:${constraint.id}`}>
      <div className="constraint-row-main">
        <span className={`constraint-kind-badge constraint-kind-badge--${constraint.kind}`}>{badge}</span>
        <code className="constraint-id">{constraint.physicalName ?? constraint.id}</code>
        {constraint.description && (
          <span className="constraint-desc-inline">{constraint.description}</span>
        )}
      </div>
      <div className="constraint-row-summary">{summary}</div>
      <div className="constraint-row-actions">
        <button className="tbl-btn tbl-btn-ghost tbl-btn-sm" onClick={onEdit}>
          <i className="bi bi-pencil" /> 編集
        </button>
        <button className="tbl-btn tbl-btn-ghost tbl-btn-sm danger" onClick={onDelete}>
          <i className="bi bi-trash" />
        </button>
      </div>
    </div>
  );
}

// ── インライン編集カード ──────────────────────────────────────────────────────

function ConstraintEditor({
  constraint, table, allTables, onUpdate, onClose, onDelete,
}: {
  constraint: Constraint;
  table: Table;
  allTables: Table[];
  onUpdate: (patch: Partial<Constraint>) => void;
  onClose: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="constraint-editor-card">
      <div className="constraint-editor-header">
        <span className={`constraint-kind-badge constraint-kind-badge--${constraint.kind}`}>
          {kindBadge(constraint.kind)}
        </span>
        <div className="constraint-editor-id-wrap">
          <label className="constraint-editor-label">制約物理名 (任意)</label>
          <input
            className="constraint-id-input"
            value={constraint.physicalName ?? ""}
            onChange={(e) =>
              onUpdate({ physicalName: (e.target.value || undefined) as never } as Partial<Constraint>)
            }
            placeholder="例: constraint_physical_name"
          />
        </div>
        <button className="tbl-btn-icon" onClick={onClose} title="閉じる">
          <i className="bi bi-x-lg" />
        </button>
      </div>

      <div className="constraint-editor-body">
        {constraint.kind === "unique" && (
          <UniqueEditor c={constraint} table={table} onUpdate={onUpdate} />
        )}
        {constraint.kind === "check" && (
          <CheckEditor c={constraint} onUpdate={onUpdate} />
        )}
        {constraint.kind === "foreignKey" && (
          <FkEditor c={constraint} table={table} allTables={allTables} onUpdate={onUpdate} />
        )}
        {constraint.kind === "exclusion" && (
          <ExclusionEditor c={constraint} table={table} onUpdate={onUpdate} />
        )}

        <label className="constraint-editor-field">
          <span>説明 (任意)</span>
          <input
            type="text"
            value={constraint.description ?? ""}
            onChange={(e) =>
              onUpdate({ description: e.target.value || undefined } as Partial<Constraint>)
            }
            placeholder="制約の目的・理由"
          />
        </label>
      </div>

      <div className="constraint-editor-footer">
        <button className="tbl-btn tbl-btn-ghost tbl-btn-sm danger" onClick={onDelete}>
          <i className="bi bi-trash" /> 削除
        </button>
        <button className="tbl-btn tbl-btn-primary tbl-btn-sm" onClick={onClose}>
          完了
        </button>
      </div>
    </div>
  );
}

// ── UNIQUE 編集 ───────────────────────────────────────────────────────────────

function UniqueEditor({
  c, table, onUpdate,
}: {
  c: UniqueConstraint;
  table: Table;
  onUpdate: (patch: Partial<Constraint>) => void;
}) {
  const toggle = (colId: LocalId) => {
    const cols = c.columnIds.includes(colId)
      ? c.columnIds.filter((x) => x !== colId)
      : [...c.columnIds, colId];
    onUpdate({ columnIds: cols } as Partial<UniqueConstraint>);
  };

  return (
    <div className="constraint-editor-field">
      <span>対象列 (1 つ以上選択)</span>
      <div className="constraint-col-chips">
        {table.columns.map((col) => (
          <label
            key={col.id}
            className={`constraint-col-chip${c.columnIds.includes(col.id) ? " selected" : ""}`}
          >
            <input
              type="checkbox"
              checked={c.columnIds.includes(col.id)}
              onChange={() => toggle(col.id)}
            />
            {col.physicalName}
          </label>
        ))}
      </div>
    </div>
  );
}

// ── CHECK 編集 ────────────────────────────────────────────────────────────────

function CheckEditor({
  c, onUpdate,
}: {
  c: CheckConstraint;
  onUpdate: (patch: Partial<Constraint>) => void;
}) {
  return (
    <label className="constraint-editor-field">
      <span>SQL 式</span>
      <input
        type="text"
        value={c.expression}
        onChange={(e) => onUpdate({ expression: e.target.value } as Partial<CheckConstraint>)}
        placeholder="例: amount > 0"
        className="constraint-expr-input"
      />
    </label>
  );
}

// ── 排他制約 編集 (#1846) ──────────────────────────────────────────────────────

function ExclusionEditor({
  c, table, onUpdate,
}: {
  c: ExclusionConstraint;
  table: Table;
  onUpdate: (patch: Partial<Constraint>) => void;
}) {
  const setElements = (elements: ExclusionElement[]) => onUpdate({ elements } as Partial<ExclusionConstraint>);
  const setElement = (i: number, next: ExclusionElement) => setElements(c.elements.map((e, k) => (k === i ? next : e)));
  const [target, setTarget] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const phys = (id: string) => colPhysical(table, id);
  const columnOptions = table.columns.map((col) => ({ value: col.id, label: `${col.physicalName}${col.name ? ` (${col.name})` : ""}` }));
  return (
    <div className="constraint-exclusion" data-testid="exclusion-editor">
      <p className="constraint-editor-note">
        どの 2 行も、全部の要素の演算子が当てはまってはいけない制約です (PostgreSQL の EXCLUDE)。PostgreSQL のほかの DB では DDL に出さず、点検が知らせます。
      </p>
      <div className="constraint-exclusion-preset" data-testid="exclusion-preset">
        <span>期間の重なりを断る形にする:</span>
        <label>対象<select value={target} onChange={(e) => setTarget(e.target.value)} data-testid="exclusion-preset-target">
          <option value="">(列)</option>{columnOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select></label>
        <label>開始<select value={from} onChange={(e) => setFrom(e.target.value)} data-testid="exclusion-preset-from">
          <option value="">(列)</option>{columnOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select></label>
        <label>終了<select value={to} onChange={(e) => setTo(e.target.value)} data-testid="exclusion-preset-to">
          <option value="">(列)</option>{columnOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select></label>
        <button type="button" className="tbl-btn tbl-btn-sm" disabled={!target || !from || !to} data-testid="exclusion-preset-apply"
          onClick={() => setElements([{ columnId: target as LocalId, operator: "=" }, { expression: `${rangeFunctionFor(table.columns.find((x) => x.id === from)?.dataType)}(${phys(from)}, ${phys(to)}, '[]')`, operator: "&&" }])}>
          この形にする
        </button>
      </div>
      <div className="constraint-exclusion-elements">
        {c.elements.map((e, i) => (
          <div key={i} className="constraint-exclusion-row" data-testid={`exclusion-element-${i}`}>
            <select aria-label={`${i + 1} つ目の要素の種類`} value={e.columnId !== undefined ? "column" : "expression"}
              onChange={(ev) => setElement(i, ev.target.value === "column" ? { columnId: (table.columns[0]?.id ?? "") as LocalId, operator: e.operator } : { expression: "", operator: e.operator })}>
              <option value="column">列</option>
              <option value="expression">式</option>
            </select>
            {e.columnId !== undefined ? (
              <select aria-label={`${i + 1} つ目の要素の列`} value={e.columnId} onChange={(ev) => setElement(i, { columnId: ev.target.value as LocalId, operator: e.operator })} data-testid={`exclusion-element-${i}-column`}>
                <option value="">(列を選ぶ)</option>
                {columnOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : (
              <input type="text" aria-label={`${i + 1} つ目の要素の式`} className="constraint-expr-input" value={e.expression ?? ""}
                onChange={(ev) => setElement(i, { expression: ev.target.value, operator: e.operator })}
                placeholder="例: daterange(valid_from, valid_to, '[]')" data-testid={`exclusion-element-${i}-expression`} />
            )}
            <select aria-label={`${i + 1} つ目の要素の演算子`} value={e.operator} onChange={(ev) => setElement(i, { ...e, operator: ev.target.value } as ExclusionElement)} data-testid={`exclusion-element-${i}-operator`}>
              {EXCLUSION_OPERATORS.map((op) => <option key={op} value={op}>{EXCLUSION_OPERATOR_LABELS[op] ?? op}</option>)}
            </select>
            <button type="button" className="tbl-btn tbl-btn-ghost tbl-btn-sm danger" aria-label={`${i + 1} つ目の要素を消す`} onClick={() => setElements(c.elements.filter((_, k) => k !== i))}>
              <i className="bi bi-x-lg" />
            </button>
          </div>
        ))}
        <button type="button" className="tbl-btn tbl-btn-sm" data-testid="exclusion-add-element"
          onClick={() => setElements([...c.elements, { columnId: "" as LocalId, operator: "=" }])}>
          <i className="bi bi-plus-lg" /> 要素を足す
        </button>
      </div>
      <label className="constraint-editor-field">
        <span>索引の種類</span>
        <select value={c.method ?? "gist"} onChange={(e) => onUpdate({ method: e.target.value === "gist" ? undefined : e.target.value } as Partial<ExclusionConstraint>)}>
          <option value="gist">期間の重なりに使う索引 (既定。gist)</option>
          <option value="spgist">空間を分けて持つ索引 (spgist)</option>
        </select>
      </label>
      <label className="constraint-editor-field">
        <span>条件つきの範囲 (任意。WHERE の式)</span>
        <input type="text" value={c.where ?? ""} onChange={(e) => onUpdate({ where: e.target.value || undefined } as Partial<ExclusionConstraint>)}
          placeholder="例: deleted_at IS NULL" className="constraint-expr-input" data-testid="exclusion-where" />
      </label>
    </div>
  );
}

// ── FOREIGN KEY 編集 ──────────────────────────────────────────────────────────

function FkEditor({
  c, table, allTables, onUpdate,
}: {
  c: ForeignKeyConstraint;
  table: Table;
  allTables: Table[];
  onUpdate: (patch: Partial<Constraint>) => void;
}) {
  const refTable = allTables.find((t) => t.id === c.referencedTableId);

  const toggleSrcCol = (colId: LocalId) => {
    const cols = c.columnIds.includes(colId)
      ? c.columnIds.filter((x) => x !== colId)
      : [...c.columnIds, colId];
    onUpdate({ columnIds: cols } as Partial<ForeignKeyConstraint>);
  };

  const toggleRefCol = (colId: LocalId) => {
    const cols = c.referencedColumnIds.includes(colId)
      ? c.referencedColumnIds.filter((x) => x !== colId)
      : [...c.referencedColumnIds, colId];
    onUpdate({ referencedColumnIds: cols } as Partial<ForeignKeyConstraint>);
  };

  return (
    <>
      <div className="constraint-editor-field">
        <span>自テーブルの列</span>
        <div className="constraint-col-chips">
          {table.columns.map((col) => (
            <label
              key={col.id}
              className={`constraint-col-chip${c.columnIds.includes(col.id) ? " selected" : ""}`}
            >
              <input
                type="checkbox"
                checked={c.columnIds.includes(col.id)}
                onChange={() => toggleSrcCol(col.id)}
              />
              {col.physicalName}
            </label>
          ))}
        </div>
      </div>

      <label className="constraint-editor-field">
        <span>参照先テーブル</span>
        <SearchableSelect
          value={c.referencedTableId ?? ""}
          onChange={(v) =>
            onUpdate({
              referencedTableId: (v || "") as TableId,
              referencedColumnIds: [],
            } as Partial<ForeignKeyConstraint>)
          }
          emptyLabel="テーブルを選択..."
          options={allTables.map((t) => ({ value: t.id, label: t.physicalName, hint: t.name }))}
          historyKey="table"
          ariaLabel="参照先テーブル"
        />
      </label>

      {refTable && (
        <div className="constraint-editor-field">
          <span>参照先列</span>
          <div className="constraint-col-chips">
            {refTable.columns.map((col) => (
              <label
                key={col.id}
                className={`constraint-col-chip${c.referencedColumnIds.includes(col.id) ? " selected" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={c.referencedColumnIds.includes(col.id)}
                  onChange={() => toggleRefCol(col.id)}
                />
                {col.physicalName}
                {col.primaryKey && <i className="bi bi-key-fill" style={{ marginLeft: 3, fontSize: 10 }} />}
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="constraint-fk-actions-row">
        <label className="constraint-editor-field">
          <span>ON DELETE</span>
          <select
            value={c.onDelete ?? ""}
            onChange={(e) =>
              onUpdate({ onDelete: (e.target.value as FkAction) || undefined } as Partial<ForeignKeyConstraint>)
            }
          >
            <option value="">(指定なし)</option>
            {FK_ACTIONS.map((a) => <option key={a} value={a}>{FK_ACTION_LABELS[a]}</option>)}
          </select>
        </label>
        <label className="constraint-editor-field">
          <span>ON UPDATE</span>
          <select
            value={c.onUpdate ?? ""}
            onChange={(e) =>
              onUpdate({ onUpdate: (e.target.value as FkAction) || undefined } as Partial<ForeignKeyConstraint>)
            }
          >
            <option value="">(指定なし)</option>
            {FK_ACTIONS.map((a) => <option key={a} value={a}>{FK_ACTION_LABELS[a]}</option>)}
          </select>
        </label>
        <label className="constraint-editor-field constraint-fk-noconstraint">
          <span>論理 FK (DDL に出力しない)</span>
          <input
            type="checkbox"
            checked={c.noConstraint ?? false}
            onChange={(e) =>
              onUpdate({ noConstraint: e.target.checked || undefined } as Partial<ForeignKeyConstraint>)
            }
          />
        </label>
      </div>
    </>
  );
}

// ── ヘルパー ──────────────────────────────────────────────────────────────────

function buildDefault(kind: ConstraintKind): Omit<Constraint, "id"> {
  switch (kind) {
    case "unique":
      return { kind, columnIds: [], description: "" } as Omit<UniqueConstraint, "id">;
    case "check":
      return { kind, expression: "", description: "" } as Omit<CheckConstraint, "id">;
    case "foreignKey":
      return {
        kind,
        columnIds: [],
        referencedTableId: "" as TableId,
        referencedColumnIds: [],
        description: "",
      } as Omit<ForeignKeyConstraint, "id">;
    case "exclusion":
      return { kind, elements: [], description: "" } as Omit<ExclusionConstraint, "id">;
  }
  const _never: never = kind;
  return _never;
}

function kindBadge(kind: Constraint["kind"]): string {
  switch (kind) {
    case "primaryKey": return "PK";
    case "unique": return "UNIQUE";
    case "check": return "CHECK";
    case "foreignKey": return "FK";
    case "exclusion": return "EXCLUDE";
  }
}

function colPhysical(table: Table, columnId: string): string {
  return table.columns.find((c) => c.id === columnId)?.physicalName ?? columnId;
}

function constraintSummary(c: Constraint, table: Table, allTables: Table[]): string {
  switch (c.kind) {
    case "primaryKey":
      // #1185 提案 C: PrimaryKeyConstraint summary (composite PK 表示)
      return c.columnIds.length > 0
        ? `PK: ${c.columnIds.map((id) => colPhysical(table, id)).join(", ")}`
        : "(列未選択)";
    case "unique":
      return c.columnIds.length > 0
        ? `列: ${c.columnIds.map((id) => colPhysical(table, id)).join(", ")}`
        : "(列未選択)";
    case "check":
      return c.expression ? `式: ${c.expression}` : "(式未設定)";
    case "foreignKey": {
      const srcCols = c.columnIds.length > 0
        ? c.columnIds.map((id) => colPhysical(table, id)).join(", ")
        : "(列未選択)";
      const refTable = allTables.find((t) => t.id === c.referencedTableId);
      const refTableName = refTable?.physicalName ?? "(参照先未設定)";
      const refCols = refTable && c.referencedColumnIds.length > 0
        ? c.referencedColumnIds.map((id) => colPhysical(refTable, id)).join(", ")
        : "?";
      const ref = refTable ? `${refTableName}(${refCols})` : refTableName;
      const onDelete = c.onDelete ? ` ON DELETE ${FK_ACTION_LABELS[c.onDelete]}` : "";
      return `${srcCols} → ${ref}${onDelete}`;
    }
    case "exclusion": {
      if (!c.elements.length) return "(要素未設定)";
      const els = c.elements.map((e) => `${e.columnId !== undefined ? colPhysical(table, e.columnId) || "(列)" : e.expression || "(式)"} WITH ${e.operator}`).join(", ");
      return `USING ${c.method ?? "gist"} (${els})${c.where ? ` WHERE ${c.where}` : ""}`;
    }
  }
}
