/**
 * ProcessFlow.context.catalogs.externalSystems 編集パネル (#278 / #570 v3 移行)
 */
import { EXTERNAL_AUTH_KIND_LABELS } from "./internal/stepCardConstants";
import { useEffect, useState } from "react";
import type { ProcessFlow, ExternalSystemCatalogEntry, ExternalAuth, ExternalAuthKind } from "../../types/v3";
import { EmptyState } from "../common/EmptyState";
import { isImeComposing } from "../../utils/imeKeys";
import { KeyName } from "../common/KeyName";
import { mcpBridge } from "../../mcp/mcpBridge";

interface Props {
  group: ProcessFlow;
  onChange: (group: ProcessFlow) => void;
  expanded?: boolean;
  onExpandedChange?: (next: boolean) => void;
  render?: "full" | "toggleOnly" | "bodyOnly";
}

// #1186 Phase 1: process-flow.v3 ExternalAuth.kind enum (7 値) に整合。iamRole / azureAd は #867 / #939 で導入された AWS Bedrock / Azure OpenAI 認証
const AUTH_KINDS: ExternalAuthKind[] = ["bearer", "basic", "apiKey", "oauth2", "iamRole", "azureAd", "none"];
const trimToUndefined = (value: string) => {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

export function ExternalSystemCatalogPanel({ group, onChange, expanded: expandedProp, onExpandedChange, render = "full" }: Props) {
  const [expandedState, setExpandedState] = useState(false);
  const isControlled = expandedProp !== undefined;
  const expanded = isControlled ? expandedProp : expandedState;
  const setExpanded = (next: boolean) => {
    if (!isControlled) setExpandedState(next);
    onExpandedChange?.(next);
  };
  const [newKey, setNewKey] = useState("");
  const catalog = group.context?.catalogs?.externalSystems ?? {};
  const keys = Object.keys(catalog);

  // secrets のキー一覧 (tokenRef ドロップダウン用)。処理フローの目録と、プロジェクト共通の目録 (catalogs/external.json) を合わせる
  const [projectSecretKeys, setProjectSecretKeys] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    // 開いたときに 1 度だけ読む。読めなければ処理フローの目録だけで選ぶ
    Promise.resolve()
      .then(() => mcpBridge.request("loadProjectCatalogs"))
      .then((c) => { if (alive) setProjectSecretKeys(Object.keys((c as { secrets?: Record<string, unknown> } | null)?.secrets ?? {})); })
      .catch(() => { /* 読めなくても編集は続けられる */ });
    return () => { alive = false; };
  }, []);
  const secretKeys = [...new Set([...Object.keys(group.context?.catalogs?.secrets ?? {}), ...projectSecretKeys])];

  const setCatalog = (next: Record<string, ExternalSystemCatalogEntry> | undefined) => {
    onChange({ ...group, context: { ...(group.context ?? {}), catalogs: { ...(group.context?.catalogs ?? {}), externalSystems: next } } });
  };

  const updateEntry = (key: string, patch: Partial<ExternalSystemCatalogEntry>) => {
    setCatalog({ ...catalog, [key]: { ...catalog[key], ...patch } });
  };

  const removeEntry = (key: string) => {
    const next = { ...catalog };
    delete next[key];
    setCatalog(Object.keys(next).length > 0 ? next : undefined);
  };

  const addEntry = () => {
    const key = newKey.trim();
    if (!key || catalog[key]) return;
    setCatalog({ ...catalog, [key]: { name: key } });
    setNewKey("");
  };

  const showToggle = render !== "bodyOnly";
  const showBody = render === "bodyOnly" || (render !== "toggleOnly" && expanded);
  return (
    <div className="catalog-panel external-system-catalog-panel">
      {showToggle && (
        <button
          type="button"
          className="catalog-panel-toggle"
          onClick={() => setExpanded(!expanded)}
        >
          <i className={`bi bi-chevron-${expanded ? "down" : "right"}`} />
          <i className="bi bi-cloud" />
          {" "}外部システム ({keys.length} 件)<KeyName>externalSystems</KeyName>
        </button>
      )}
      {showBody && (
        <div className="catalog-panel-body">
          <div className="catalog-help">
            同じ外部システム (Stripe 等) を複数 step で使う場合の共通設定。
            ExternalSystemStep.systemRef から参照。
          </div>
          {keys.length === 0 && <EmptyState compact noun="エントリ" icon="bi-journal-plus" hint="「追加」から登録します。" />}
          {keys.map((k) => {
            const e = catalog[k];
            const auth: ExternalAuth = e.auth ?? { kind: "none" };
            return (
              <div className="catalog-row" key={k}>
                <div className="catalog-row-header">
                  <span className="catalog-key-badge">{k}</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-link text-danger ms-auto"
                    onClick={() => removeEntry(k)}
                    title="削除"
                  >
                    <i className="bi bi-trash" />
                  </button>
                </div>
                <div className="catalog-row-fields">
                  <label className="catalog-wide">
                    名前<KeyName>name</KeyName>
                    <input
                      className="form-control form-control-sm"
                      value={e.name}
                      onChange={(ev) => updateEntry(k, { name: ev.target.value })}
                      placeholder="例: Stripe Japan"
                    />
                  </label>
                  <label className="catalog-wide">
                    接続先 URL<KeyName>baseUrl</KeyName>
                    <input
                      className="form-control form-control-sm"
                      value={e.baseUrl ?? ""}
                      onChange={(ev) => updateEntry(k, { baseUrl: ev.target.value || undefined })}
                      placeholder="例: https://api.stripe.com"
                    />
                  </label>
                  <label className="catalog-wide" data-field-path="openApiSpec">
                    OpenAPI の定義<KeyName>openApiSpec</KeyName>
                    <input
                      className="form-control form-control-sm"
                      data-field-path="openApiSpec"
                      value={e.openApiSpec ?? ""}
                      onChange={(ev) => updateEntry(k, { openApiSpec: trimToUndefined(ev.target.value) })}
                      placeholder="例: https://raw.githubusercontent.com/stripe/openapi/master/openapi/spec3.json"
                    />
                  </label>
                  <label>
                    認証の方式<KeyName>auth.kind</KeyName>
                    <select
                      className="form-select form-select-sm"
                      value={auth.kind}
                      onChange={(ev) => {
                        const kind = ev.target.value as ExternalAuthKind;
                        // oauth2 をやめたら、その方式だけの欄 (隠れる) も消す
                        const { tokenUrl: _u, audience: _a, scope: _s, clientIdRef: _i, clientSecretRef: _c, ...rest } = auth;
                        updateEntry(k, { auth: kind === "oauth2" ? { ...auth, kind } : { ...rest, kind } });
                      }}
                    >
                      {AUTH_KINDS.map((a) => <option key={a} value={a}>{EXTERNAL_AUTH_KIND_LABELS[a] ?? a}</option>)}
                    </select>
                  </label>
                  <label>
                    認証トークンの参照<KeyName>auth.tokenRef</KeyName>
                    {secretKeys.length > 0 ? (
                      <select
                        className="form-select form-select-sm"
                        value={auth.tokenRef ?? ""}
                        onChange={(ev) => updateEntry(k, { auth: { ...auth, tokenRef: ev.target.value || undefined } })}
                      >
                        <option value="">—</option>
                        {secretKeys.map((s) => <option key={s} value={`@secret.${s}`}>@secret.{s}</option>)}
                      </select>
                    ) : (
                      <input
                        className="form-control form-control-sm"
                        value={auth.tokenRef ?? ""}
                        onChange={(ev) => updateEntry(k, { auth: { ...auth, tokenRef: ev.target.value || undefined } })}
                        placeholder="例: ENV:STRIPE_SECRET_KEY or @secret.X"
                      />
                    )}
                  </label>
                  {auth.kind === "oauth2" && (
                    <>
                      <label>
                        鍵の取り先 (client credentials)<KeyName>auth.tokenUrl</KeyName>
                        <input
                          className="form-control form-control-sm"
                          aria-label="鍵の取り先"
                          value={auth.tokenUrl ?? ""}
                          onChange={(ev) => updateEntry(k, { auth: { ...auth, tokenUrl: ev.target.value || undefined } })}
                          onBlur={(ev) => updateEntry(k, { auth: { ...auth, tokenUrl: trimToUndefined(ev.target.value) } })}
                          placeholder="例: https://auth.example.com/oauth2/token"
                        />
                      </label>
                      <label>
                        audience<KeyName>auth.audience</KeyName>
                        <input
                          className="form-control form-control-sm"
                          aria-label="audience"
                          value={auth.audience ?? ""}
                          onChange={(ev) => updateEntry(k, { auth: { ...auth, audience: ev.target.value || undefined } })}
                          onBlur={(ev) => updateEntry(k, { auth: { ...auth, audience: trimToUndefined(ev.target.value) } })}
                          placeholder="例: https://api.example.com"
                        />
                      </label>
                      <label>
                        scope (空白で区切る)<KeyName>auth.scope</KeyName>
                        <input
                          className="form-control form-control-sm"
                          aria-label="scope"
                          value={auth.scope ?? ""}
                          onChange={(ev) => updateEntry(k, { auth: { ...auth, scope: ev.target.value || undefined } })}
                          onBlur={(ev) => updateEntry(k, { auth: { ...auth, scope: trimToUndefined(ev.target.value) } })}
                          placeholder="例: runner:invoke"
                        />
                      </label>
                      <SecretRefField label="client の id の参照" field="auth.clientIdRef" value={auth.clientIdRef} secretKeys={secretKeys} onChange={(v) => updateEntry(k, { auth: { ...auth, clientIdRef: v } })} />
                      <SecretRefField label="client の secret の参照" field="auth.clientSecretRef" value={auth.clientSecretRef} secretKeys={secretKeys} onChange={(v) => updateEntry(k, { auth: { ...auth, clientSecretRef: v } })} />
                    </>
                  )}
                  <label>
                    タイムアウト (ミリ秒)<KeyName>timeoutMs</KeyName>
                    <input
                      type="number"
                      className="form-control form-control-sm"
                      value={e.timeoutMs ?? ""}
                      min={0}
                      onChange={(ev) => updateEntry(k, { timeoutMs: ev.target.value === "" ? undefined : Number(ev.target.value) })}
                    />
                  </label>
                  <label>
                    再試行の回数<KeyName>retry.maxAttempts</KeyName>
                    <input
                      type="number"
                      className="form-control form-control-sm"
                      value={e.retryPolicy?.maxAttempts ?? ""}
                      min={1}
                      onChange={(ev) => {
                        const n = ev.target.value === "" ? undefined : Number(ev.target.value);
                        if (n === undefined) {
                          updateEntry(k, { retryPolicy: undefined });
                        } else {
                          updateEntry(k, { retryPolicy: { ...(e.retryPolicy ?? { maxAttempts: 1 }), maxAttempts: n } });
                        }
                      }}
                    />
                  </label>
                  <label className="catalog-wide">
                    説明<KeyName>description</KeyName>
                    <input
                      className="form-control form-control-sm"
                      value={e.description ?? ""}
                      onChange={(ev) => updateEntry(k, { description: ev.target.value || undefined })}
                    />
                  </label>
                </div>
              </div>
            );
          })}
          <div className="catalog-row catalog-row-add">
            <input
              className="form-control form-control-sm catalog-new-key"
              placeholder="新規 system id (例: stripe)"
              value={newKey}
              onChange={(ev) => setNewKey(ev.target.value)}
              onKeyDown={(ev) => { if (ev.key === "Enter" && !isImeComposing(ev)) { ev.preventDefault(); addEntry(); } }}
            />
            <button
              type="button"
              className="btn btn-sm btn-outline-primary"
              onClick={addEntry}
              disabled={!newKey.trim() || Object.hasOwn(catalog, newKey.trim())}
            >
              <i className="bi bi-plus-lg" /> 追加
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** 秘密情報の参照 (@secret.<key>) を選ぶ欄。目録に秘密情報があれば選ぶ形、無ければ文字で入れる (#1631) */
function SecretRefField({ label, field, value, secretKeys, onChange }: { label: string; field: string; value: string | undefined; secretKeys: string[]; onChange: (v: string | undefined) => void }) {
  return (
    <label>
      {label}<KeyName>{field}</KeyName>
      {secretKeys.length > 0 ? (
        <select className="form-select form-select-sm" aria-label={label} value={value ?? ""} onChange={(ev) => onChange(ev.target.value || undefined)}>
          <option value="">—</option>
          {secretKeys.map((s) => <option key={s} value={`@secret.${s}`}>@secret.{s}</option>)}
          {value && !secretKeys.some((s) => `@secret.${s}` === value) && <option value={value}>{value} (目録に無い)</option>}
        </select>
      ) : (
        <input className="form-control form-control-sm" aria-label={label} value={value ?? ""} onChange={(ev) => onChange(trimToUndefined(ev.target.value))} placeholder="例: @secret.runnerClientSecret" />
      )}
    </label>
  );
}
