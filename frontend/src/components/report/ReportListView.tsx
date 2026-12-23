/**
 * 帳票一覧 (/report/list)。
 *
 * 一覧の操作 (選択・キーボード・ソート) は docs/spec/list-common.md の共通部品に従う。
 * 新規作成・複製・削除ができる。編集は /report/edit/:id (ReportEditor)。
 * 仕様: docs/spec/report.md
 */
import { ModalShell } from "../common/ModalShell";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { REPORT_FORMAT_LABELS, validateReport, type Report } from "@harmony/shared";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import { mcpBridge } from "../../mcp/mcpBridge";
import { buildDefaultReport, deleteReport, errorText, listReports, saveReport, useReports } from "../../store/reportStore";
import { DataList, type DataListColumn } from "../common/DataList";
import { useListGrouping } from "../../hooks/useListGrouping";
import { maturityGroupName, type ListGroupOption } from "../../utils/listGroup";
import { useOpenedSortAccessor } from "../../hooks/useOpenedSortAccessor";
import { LastEditor } from "../common/LastEditor";
import { useLastEditors } from "../../hooks/useLastEditors";
import { computeRowMarks } from "../../utils/rowMarks";
import { ListViewBar } from "../common/ListViewBar";
import { EntityIdInput, type EntityIdValidationState } from "../common/EntityIdInput";
import { useListSelection } from "../../hooks/useListSelection";
import { useListSort } from "../../hooks/useListSort";
import { makeDuplicatedEntityId } from "../../utils/entityIdSuggestion";
import "../../styles/businessFlow.css";
import "../../styles/report.css";
import { useQuickCreate } from "../../hooks/useQuickCreate";
import { reportFailure } from "../../utils/failureToast";
import { EmptyState } from "../common/EmptyState";
import { LIST_TITLES } from "../common/listTitles";
import { createWithTemporaryId, EntityIdTakenError } from "../common/createWithTemporaryId";

const MATURITY: Record<string, string> = { draft: "作成中", provisional: "レビュー中", committed: "確定" };

export function ReportListView() {
  const navigate = useNavigate();
  const { wsPath } = useWorkspacePath();
  const { reports: flows, unreadable, loaded, reload } = useReports();
  const [query, setQuery] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  // クイックオープン (Ctrl+K) の「新しく作る」から来たときは、追加ダイアログを開く
  useQuickCreate("report", () => setShowAdd(true));
  const [addId, setAddId] = useState("");
  const [addName, setAddName] = useState("");
  const [addValidation, setAddValidation] = useState<EntityIdValidationState>({ isFormatValid: false, isUnique: true, isInvalid: true });
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    mcpBridge.startWithoutEditor();
    const off = mcpBridge.onStatusChange((s) => { if (s === "connected") reload().catch((err) => reportFailure(err, "帳票一覧の読み込み")); });
    return off;
  }, [reload]);

  const lastEditors = useLastEditors();
  const rowMarks = useMemo(() => computeRowMarks(flows, (x) => x.id, (x) => x.name), [flows]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? flows.filter((f) => f.name.toLowerCase().includes(q) || f.id.includes(q)) : flows;
  }, [flows, query]);

  const sortAccessor = useCallback((f: Report, key: string): string | number => {
    switch (key) {
      case "name": return f.name;
      case "id": return f.id;
      case "steps": return f.sections.length;
      case "updatedAt": return f.updatedAt ?? "";
      default: return "";
    }
  }, []);
    const groupOptions = useMemo<ListGroupOption<Report>[]>(() => [
    { id: "maturity", label: "成熟度", keyOf: (f) => maturityGroupName(f.maturity) },
  ], []);
  const grouping = useListGrouping(groupOptions, "report-list");
  const sortAccessorOpened = useOpenedSortAccessor(sortAccessor, "report", (x: Report) => String(x.id));
  const sort = useListSort(filtered, sortAccessorOpened, grouping.active?.keyOf ?? null);
  const selection = useListSelection(sort.sorted, (f) => f.id);

  const open = useCallback((f: Report) => navigate(wsPath(`/report/edit/${encodeURIComponent(f.id)}`)), [navigate, wsPath]);

  // 作れなかった理由 (打った ID がほかの人に先に使われた など)。どの ID で作れなかったかと一緒に持ち、窓の中に出す (打った内容は残す #1763)
  const [addError, setAddError] = useState<{ id: string; message: string } | null>(null);
  // 窓を閉じる (キャンセル・枠の外・Esc)。前に断られた理由を残さない (開き直すと、同じ ID でも理由が出たままだった #1775 の 9)
  const closeAdd = () => { setShowAdd(false); setAddError(null); };
  const create = async () => {
    if (addValidation.isInvalid || !addName.trim()) return;
    setAddError(null);
    let createdId: string;
    try {
      // 作るときだけの保存で作る。「仮の ID を付ける」の ID が先に使われていたら、次の番号で作り直す (打った ID は変えない #1763)
      createdId = (await createWithTemporaryId({
        id: addId, kind: "report", renumber: addValidation.isSystemTemporary === true,
        existingIds: async () => (await listReports()).map((x) => x.id),
        create: (cid) => saveReport(buildDefaultReport(cid, addName.trim()), { createOnly: true }),
      })).id;
    } catch (e) {
      if (e instanceof EntityIdTakenError) { setAddError({ id: e.id, message: e.message }); return; }
      setMessage(`作成できませんでした: ${errorText(e)}`); setShowAdd(false); reload().catch((err) => reportFailure(err, "帳票一覧の読み込み")); return;
    }
    setShowAdd(false); setAddId(""); setAddName("");
    // 作成した直後は、自動で編集を始める (編集画面が受け取る)
    try { sessionStorage.setItem(`harmony-auto-edit:report:${createdId}`, "1"); } catch { /* 使えなくても開くだけ */ }
    navigate(wsPath(`/report/edit/${encodeURIComponent(createdId)}`));
  };

  const duplicate = async (items: Report[]) => {
    const taken = new Set(flows.map((f) => f.id));
    for (const f of items) {
      const id = makeDuplicatedEntityId(f.id, taken);
      taken.add(id);
      const { createdAt: _c, updatedAt: _u, ...rest } = f;
      void _c; void _u;
      try {
        await saveReport({ ...rest, id, name: `${f.name} (コピー)` }, { createOnly: true });
      } catch (e) { setMessage(`複製できませんでした: ${errorText(e)}`); reload().catch((err) => reportFailure(err, "帳票一覧の読み込み")); return; }
    }
    setMessage(`${items.length} 件を複製しました`);
  };

  const remove = async (items: Report[]) => {
    if (!items.length) return;
    if (!window.confirm(`帳票 ${items.map((f) => `「${f.name}」`).join("、")} を削除します。元に戻せません。よろしいですか?`)) return;
    for (const f of items) await deleteReport(f.id);
    selection.clearSelection();
    setMessage(`${items.length} 件を削除しました`);
  };

  const columns = useMemo<DataListColumn<Report>[]>(() => [
    { key: "name", header: "名前", sortable: true, sortAccessor: (f) => f.name, render: (f) => <span className="bfl-name">{f.name}</span> },
    { key: "id", header: "ID", sortable: true, sortAccessor: (f) => f.id, render: (f) => <code>{f.id}</code> },
    { key: "output", header: "出力", width: "150px", render: (f) => `${REPORT_FORMAT_LABELS[f.output?.format ?? "pdf"]}${f.output?.format === "csv" ? "" : ` ${f.output?.paper ?? "A4"} ${f.output?.orientation === "landscape" ? "横" : "縦"}`}` },
    { key: "sections", header: "部", width: "60px", align: "right", render: (f) => f.sections.length },
    { key: "fields", header: "項目", width: "70px", align: "right", sortable: true, sortAccessor: (f) => f.sections.reduce((n, s) => n + s.fields.length, 0), render: (f) => f.sections.reduce((n, s) => n + s.fields.length, 0) },
    {
      key: "issues", header: "要確認", width: "90px", align: "right",
      render: (f) => {
        const n = validateReport(f).filter((i) => i.severity !== "info" && !/^unknown-/.test(i.code)).length;
        return n ? <span className="bfl-issues">{n}</span> : <span className="bfl-ok">なし</span>;
      },
    },
    { key: "maturity", header: "成熟度", width: "100px", render: (f) => MATURITY[f.maturity ?? ""] ?? "" },
    { key: "updatedAt", header: "更新", width: "110px", sortable: true, sortAccessor: (f) => f.updatedAt ?? "", render: (f) => <>{f.updatedAt ? new Date(f.updatedAt).toLocaleDateString("ja-JP") : ""}<LastEditor edit={lastEditors.get(`report:${f.id}`)} /></> },
  ], [lastEditors]);

  const selected = flows.filter((f) => selection.selectedIds.has(f.id));

  return (
    <div className="bfl" data-testid="report-list">
      <div className="bfl-head">
        <h2><i className="bi bi-file-earmark-text" /> {LIST_TITLES.report}</h2>
        <input className="bfl-search" type="search" placeholder="名前・ID で絞り込み" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="絞り込み" />
        <div className="bfl-actions">
          <button type="button" className="bfe-btn bfe-btn-primary" onClick={() => setShowAdd(true)} data-testid="rp-add"><i className="bi bi-plus-lg" /> 帳票を追加</button>
          <button type="button" className="bfe-btn" disabled={!selected.length} onClick={() => duplicate(selected)} data-testid="rp-duplicate"><i className="bi bi-files" /> 複製</button>
          <button type="button" className="bfe-btn bfe-btn-danger" disabled={!selected.length} onClick={() => remove(selected)} data-testid="rp-delete"><i className="bi bi-trash" /> 削除</button>
        </div>
      </div>
      {message && <p className="bfl-message" role="status">{message}</p>}
      {unreadable.length > 0 && (
        <p className="bfl-unreadable" role="alert" data-testid="unreadable-files">
          <i className="bi bi-exclamation-triangle" /> 読めない帳票のファイルがあります (JSON が壊れています): {unreadable.map((f) => <code key={f}>{f}</code>)}。ファイルを直すか、同じ ID で保存し直すと退避して置き換えます。
        </p>
      )}
      <ListViewBar listKey="report-list" query={query} onQuery={setQuery} sort={sort} />
      <DataList ariaLabel="帳票の一覧"
        prefsKey="report-list"
          rowMark={(x) => rowMarks.get(x.id) ?? null}
          recentSort
          bulk={{ favoriteKey: (x) => `report:${x.id}` }}
          grouping={grouping}
        items={sort.sorted}
        columns={columns}
        getId={(f) => f.id}
        selection={selection}
        sort={sort}
        openHint onActivate={open}
        onRowDelete={(f) => remove([f])}
        layout="list"
        showNumColumn
        variant="dark"
        className="bfl-data-list"
        emptyMessage={loaded
          ? <EmptyState suggest={{ names: flows.map((x) => x.name ?? ""), query: query, onPick: setQuery }} noun="帳票" icon="bi-file-earmark-text" hint="納品書・一覧表などの出力を、部と項目で決めます" filtered={!!query} onCreate={() => setShowAdd(true)} onClear={() => setQuery("")} />
          : <p>読み込み中…</p>}
      />
      {showAdd && (
        <div className="bfe-modal-overlay" onClick={closeAdd}>
          <ModalShell className="bfe-modal" ariaLabel="帳票追加" onEscape={closeAdd} onClick={(e) => e.stopPropagation()}>
            <h3>帳票追加</h3>
            <label className="bfe-field">
              <span>名前</span>
              <input autoFocus value={addName} onChange={(e) => setAddName(e.target.value)} placeholder="例: 納品書" data-testid="rp-add-name" />
            </label>
            <div className="bfe-field">
              <span>ID (kebab-case)</span>
              <EntityIdInput value={addId} onChange={setAddId} name={addName} existingIds={flows.map((f) => f.id)} entityLabel="帳票" onValidationChange={setAddValidation} onEnter={create} inputId="rp-add-id" />
            </div>
            {addError && addError.id === addId.trim() && <div className="create-dialog-error" role="alert" data-testid="create-dialog-error">{addError.message}</div>}
            <div className="bfe-modal-actions">
              <button type="button" className="bfe-btn" onClick={closeAdd}>キャンセル</button>
              <button type="button" className="bfe-btn bfe-btn-primary" disabled={addValidation.isInvalid || !addName.trim()} onClick={create} data-testid="rp-add-submit">作成</button>
            </div>
          </ModalShell>
        </div>
      )}
    </div>
  );
}
