/**
 * 設計書ビュー。ワークスペースの設計データ (画面 / 処理フロー / テーブル / 規約) から
 * 基本設計書・処理設計書を組み立てて表示し、HTML ファイルとして保存できるようにする。
 * 生成は @harmony/shared の buildDesignDocument (CLI の scripts/export-design-doc.mjs と共通)。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { buildDesignDocument, defaultSeverityFilter, issueCounts, renderStandaloneDesignDoc, skippedIssues, type DesignDocInput, type ExportFormat } from "@harmony/shared";
import { useNavigate } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import { designIssuesRoute } from "../../utils/designIssuesRoute";
import { mcpBridge } from "../../mcp/mcpBridge";
import { loadDesignInput } from "./loadDesignInput";
import { DocTemplateDialog } from "./DocTemplateDialog";
import { ExportPresetBar } from "./ExportPresetBar";
import { inputForPreset } from "../../utils/exportPresets";
import { designDocx, designXlsx, DOCX_MIME, XLSX_MIME, officeFileStem } from "./officeExport";
import { saveBytesFile } from "../analysis/fileIo";
import { reportFailure } from "../../utils/failureToast";
import "../../styles/designDocument.css";

export function DesignDocumentView() {
  const [input, setInput] = useState<DesignDocInput | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [templateOpen, setTemplateOpen] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  /** 設計を読む (状態は、結果が来てから変える) */
  const fetchInput = useCallback(() => {
    loadDesignInput()
      .then((r) => { setInput(r.input); setSkipped(r.skipped); setError(null); })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, []);
  /** 読み直す (「読み込み中」に戻してから読む) */
  const reload = useCallback(() => { setLoading(true); fetchInput(); }, [fetchInput]);

  useEffect(() => {
    mcpBridge.startWithoutEditor();
    fetchInput(); // 最初は「読み込み中」から始まっているので、状態を触らずに読む
    // onStatusChange は、登録したその場で、いまの状態を 1 回知らせる。それは「接続が戻った」ではないので、読み直さない (以前は、接続済みで開くと設計を 2 回読んでいた)
    let registered = false;
    const off = mcpBridge.onStatusChange((st) => { if (registered && st === "connected") reload(); });
    registered = true;
    return off;
  }, [reload, fetchInput]);

  const doc = useMemo(() => (input ? buildDesignDocument(input) : null), [input]);
  // 件数は、設計の分析・ダッシュボードと同じ数え方 (読めなかったファイルはエラー。#1785)
  const counts = useMemo(() => issueCounts([...skippedIssues(skipped), ...(doc?.issues ?? [])]), [doc, skipped]);
  const navigate = useNavigate();
  const { wsPath } = useWorkspacePath();
  /** 要確認の一覧は設計の分析の 1 か所。「見る」で、エラーと警告の絞り込みのまま開く */
  const openIssues = () => navigate(wsPath(designIssuesRoute(defaultSeverityFilter(counts))));

  const scrollTo = useCallback((id: string) => {
    const el = bodyRef.current?.querySelector(`#${CSS.escape(id)}`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  // 本文内のページ内リンクは URL を変えずに本文をスクロールする
  const onBodyClick = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    const href = a?.getAttribute("href");
    if (href?.startsWith("#")) { e.preventDefault(); scrollTo(href.slice(1)); }
  };

  const standalone = useCallback(() => (input ? renderStandaloneDesignDoc({ ...input, generatedAt: new Date().toISOString() }) : ""), [input]);

  const saveHtml = () => {
    if (!input) return;
    const blob = new Blob([standalone()], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    // 日本語のファイル名はブラウザによって無視され "download" になるため、英数字のプロジェクト ID を使う
    a.download = `${(input.project.id ?? "").replace(/[^A-Za-z0-9_-]+/g, "") || "harmony"}-design-document.html`;
    // 文書に入っていないリンクでは download 属性 (ファイル名) が無視されるブラウザがあるため一時的に追加する
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const saveOffice = (kind: "docx" | "xlsx") => {
    if (!input) return;
    try {
      const withDate = { ...input, generatedAt: new Date().toISOString() };
      if (kind === "docx") saveBytesFile(`${officeFileStem(input)}.docx`, designDocx(withDate), DOCX_MIME);
      else saveBytesFile(`${officeFileStem(input)}.xlsx`, designXlsx(withDate), XLSX_MIME);
    } catch (e) { reportFailure(e, kind === "docx" ? "設計書の Word への書き出し" : "設計書の Excel への書き出し"); }
  };

  /** 保存した書き出しの設定で出す (載せない章だけ差し替える。体裁のファイルは書き換えない) */
  const runPreset = (format: ExportFormat, excludeChapters: string[]) => {
    if (!input) return;
    const sub = inputForPreset(input, { name: "", format, excludeChapters });
    const withDate = { ...sub, generatedAt: new Date().toISOString() };
    try {
      if (format === "docx") saveBytesFile(`${officeFileStem(sub)}.docx`, designDocx(withDate), DOCX_MIME);
      else if (format === "xlsx") saveBytesFile(`${officeFileStem(sub)}.xlsx`, designXlsx(withDate), XLSX_MIME);
      else {
        const blob = new Blob([renderStandaloneDesignDoc(withDate)], { type: "text/html;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = `${(input.project.id ?? "").replace(/[^A-Za-z0-9_-]+/g, "") || "harmony"}-design-document.html`; a.style.display = "none";
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (e) { reportFailure(e, "設計書の書き出し"); }
  };

  const openInNewTab = () => {
    if (!input) return;
    const url = URL.createObjectURL(new Blob([standalone()], { type: "text/html;charset=utf-8" }));
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <div className="ddv-root" data-testid="design-document-view">
      <header className="ddv-toolbar">
        <h1 className="ddv-title"><i className="bi bi-journal-text" /> 設計書</h1>
        <span className="ddv-sub">画面・処理フロー・テーブル・規約の設計データから生成した基本設計書 / 処理設計書です。</span>
        <span className="ddv-spacer" />
        {doc && (
          <button type="button" className={`ddv-issues${counts.error ? " has-error" : counts.warning ? " has-warning" : ""}`} onClick={openIssues} data-testid="ddv-issues" title="設計の分析の要確認で、指摘の一覧を開きます">
            <i className="bi bi-clipboard-check" /> 要確認 {counts.error + counts.warning} 件{counts.info > 0 && <small className="ddv-issues-info"> (情報 {counts.info})</small>} <span className="ddv-issues-open">見る</span>
          </button>
        )}
        <button type="button" className="ddv-btn" onClick={reload} disabled={loading} title="最新の設計データで作り直す"><i className="bi bi-arrow-clockwise" /> 再生成</button>
        <button type="button" className="ddv-btn" onClick={openInNewTab} disabled={!doc} title="別タブで開く (印刷はこちらから)"><i className="bi bi-box-arrow-up-right" /> 別タブで開く</button>
        <button type="button" className="ddv-btn" onClick={() => setTemplateOpen(true)} disabled={!doc} title="表紙・載せる章・改訂履歴を設定する" data-testid="ddv-template"><i className="bi bi-file-earmark-richtext" /> 体裁・改訂履歴</button>
        {input && <ExportPresetBar input={input} onRun={runPreset} onSaved={reload} />}
        <button type="button" className="ddv-btn" onClick={() => saveOffice("docx")} disabled={!doc} title="Word (.docx) で保存 (図と画面の見本は含みません)" data-testid="ddv-save-docx"><i className="bi bi-file-earmark-word" /> Word</button>
        <button type="button" className="ddv-btn" onClick={() => saveOffice("xlsx")} disabled={!doc} title="Excel (.xlsx) で保存 (章ごとのシート)" data-testid="ddv-save-xlsx"><i className="bi bi-file-earmark-excel" /> Excel</button>
        <button type="button" className="ddv-btn primary" onClick={saveHtml} disabled={!doc} data-testid="ddv-save-html"><i className="bi bi-download" /> HTML で保存</button>
      </header>
      {templateOpen && input && <DocTemplateDialog input={input} onClose={() => setTemplateOpen(false)} onSaved={reload} />}
      {skipped.length > 0 && (
        <p className="ddv-skipped" role="alert" data-testid="ddv-skipped">
          <i className="bi bi-exclamation-triangle" /> 読めないものがあるため、設計書に載っていません (JSON が壊れている・読み込みに失敗した): {skipped.map((f) => <code key={f}>{f}</code>)}
        </p>
      )}
      {error ? (
        <div className="ddv-message">設計データを読み込めませんでした: {error}</div>
      ) : !doc ? (
        <div className="ddv-message">設計書を作成しています…</div>
      ) : (
        <div className="ddv-body">
          <nav className="ddv-toc" aria-label="目次">
            {doc.toc.map((t) => (
              <button key={t.id} type="button" className={`ddv-toc-${t.level}`} onClick={() => scrollTo(t.id)}>{t.title}</button>
            ))}
          </nav>
          <div className="ddv-page" ref={bodyRef} onClick={onBodyClick} data-theme-audit-skip>
            <style>{doc.css}</style>
            {/* 表紙の題名 (h1) は、設計書の中のものなので、画面では 1 段下げる (画面の見出しの h1 と重ねない。続編 第 10 弾 #186)。単体 HTML は、そのまま h1 */}
            <div dangerouslySetInnerHTML={{ __html: doc.html.replace(/<h1 class="hd-cover-title"/, '<h1 aria-level="2" class="hd-cover-title"') }} />
          </div>
        </div>
      )}
    </div>
  );
}
