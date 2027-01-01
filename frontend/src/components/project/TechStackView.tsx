/**
 * 技術スタック選定画面 (#826)。
 *
 * AI コード生成のためのターゲット技術スタックをプロジェクト単位で設定する。
 * 設定値は project.techStack に永続化され、AI がコード生成時の指針として利用する。
 *
 * レイアウト:
 *   左ペイン (220px) — カテゴリツリー
 *   中央             — 選択中カテゴリのラジオ群 + 説明
 *   右ペイン (260px) — 選択サマリ + 制約違反 warning
 */

import { useState, useEffect, useCallback } from "react";
import { useTransientState } from "../../hooks/useTransientState";
import { loadRawProject, saveTechStack } from "../../store/flowStore";
import { validateTechStackConstraints } from "../../utils/techStackConstraints";
import { TECH_STACK_PRESETS, applyPreset } from "../../utils/techStackPresets";
import type {
  HarmonyTechStack,
  TechStackDesigner,
  TechStackBackend,
  TechStackDatabase,
  TechStackFrontend,
  TechStackAuth,
  TechStackDeployment,
} from "../../types/v3/harmony";

// ── 定数 ───────────────────────────────────────────────────────────────────────

type CategoryId = "designer" | "backend" | "database" | "frontend" | "auth" | "deployment";

interface Category {
  id: CategoryId;
  label: string;
  icon: string;
}

const CATEGORIES: Category[] = [
  { id: "designer",   label: "画面デザイン",   icon: "bi-brush" },
  { id: "backend",    label: "バックエンド",   icon: "bi-server" },
  { id: "database",   label: "データベース",   icon: "bi-database" },
  { id: "frontend",   label: "フロントエンド", icon: "bi-window" },
  { id: "auth",       label: "認証",           icon: "bi-shield-lock" },
  { id: "deployment", label: "デプロイ",       icon: "bi-cloud-upload" },
];

// ── ラジオ選択コンポーネント ──────────────────────────────────────────────────

interface RadioOption {
  value: string;
  label: string;
  description?: string;
  /** ラベルの横に出す印 (例: 「推奨」) */
  badge?: string;
}

interface RadioGroupProps {
  name: string;
  options: RadioOption[];
  value: string | undefined;
  onChange: (v: string) => void;
  /** true のとき、どれも選べない (組合せの都合で無効な欄) */
  disabled?: boolean;
}

function RadioGroup({ name, options, value, onChange, disabled }: RadioGroupProps) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {options.map((opt) => (
        <label
          key={opt.value}
          style={{
            display: "flex", alignItems: "flex-start", gap: 8,
            padding: "10px 12px", borderRadius: 6, cursor: disabled ? "not-allowed" : "pointer",
            opacity: disabled ? 0.5 : 1,
            background: value === opt.value ? "var(--hm-accent-soft)" : "var(--hm-surface)",
            border: `1px solid ${value === opt.value ? "var(--hm-accent)" : "var(--hm-border)"}`,
          }}
        >
          <input
            type="radio"
            name={name}
            value={opt.value}
            checked={value === opt.value}
            disabled={disabled}
            onChange={() => onChange(opt.value)}
            style={{ marginTop: 3, flexShrink: 0 }}
          />
          <div>
            <div style={{ fontWeight: 500, fontSize: 13 }}>
              {opt.label}
              {opt.badge && (
                <span
                  data-testid={`radio-badge-${opt.value}`}
                  style={{
                    marginLeft: 8, padding: "1px 6px", borderRadius: 4, fontSize: 11, fontWeight: 600,
                    background: "var(--hm-accent-soft)", color: "var(--hm-accent)", border: "1px solid var(--hm-accent)",
                  }}
                >
                  {opt.badge}
                </span>
              )}
            </div>
            {opt.description && (
              <div style={{ fontSize: 11, color: "var(--hm-fg-muted)", marginTop: 2 }}>{opt.description}</div>
            )}
          </div>
        </label>
      ))}
    </div>
  );
}

// ── カテゴリパネル ──────────────────────────────────────────────────────────────

function DesignerPanel({
  value,
  onChange,
}: {
  value: TechStackDesigner;
  onChange: (v: TechStackDesigner) => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
      <div>
        <h3 style={{ margin: "0 0 12px", fontSize: 13, color: "var(--hm-fg-muted)", textTransform: "uppercase" as const, letterSpacing: 1 }}>
          CSS フレームワーク
        </h3>
        <RadioGroup
          name="designer-css-framework"
          value={value.cssFramework ?? "bootstrap"}
          onChange={(v) => onChange({ ...value, cssFramework: v as TechStackDesigner["cssFramework"] })}
          options={[
            { value: "bootstrap", label: "Bootstrap 5",  description: "生成する画面コードで Bootstrap 5 を使う。" },
            { value: "tailwind",  label: "Tailwind CSS", description: "生成する画面コードで Tailwind CSS を使う。" },
          ]}
        />
      </div>
    </div>
  );
}

function BackendPanel({
  value,
  onChange,
}: {
  value: TechStackBackend;
  onChange: (v: TechStackBackend) => void;
}) {
  // 言語の表示上の既定は java。TypeScript 以外では ORM は選べない
  const ormDisabled = (value.language ?? "java") !== "typescript";
  // 言語を変えて ORM の指定が外れたとき、外れたことを知らせる (TypeScript に戻す、または選び直すまで)
  const [dropped, setDropped] = useState<{ orm: TechStackBackend["orm"]; language: string } | null>(null);
  // プリセットなどで別の言語に変わったあとは、前の注記を出さない (外したときの言語のままのときだけ出す)
  const droppedOrm = dropped && dropped.language === (value.language ?? "java") ? dropped.orm : null;
  const clearOrm = () => {
    const { orm: _orm, ...rest } = value;
    onChange(rest);
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
      <div>
        <h3 style={{ margin: "0 0 12px", fontSize: 13, color: "var(--hm-fg-muted)", textTransform: "uppercase" as const, letterSpacing: 1 }}>
          言語
        </h3>
        <RadioGroup
          name="backend-language"
          value={value.language ?? "java"}
          onChange={(v) => {
            const language = v as TechStackBackend["language"];
            // ORM は TypeScript のときだけ意味を持つ。TypeScript 以外に変えたら、ORM の指定は外す
            if (language !== "typescript" && value.orm !== undefined) {
              const { orm: _orm, ...rest } = value;
              setDropped({ orm: value.orm, language: language ?? "java" });
              onChange({ ...rest, language });
            } else {
              if (language === "typescript") setDropped(null);
              onChange({ ...value, language });
            }
          }}
          options={[
            { value: "java",       label: "Java" },
            { value: "kotlin",     label: "Kotlin" },
            { value: "typescript", label: "TypeScript" },
            { value: "python",     label: "Python" },
            { value: "go",         label: "Go" },
          ]}
        />
      </div>
      <div>
        <h3 style={{ margin: "0 0 12px", fontSize: 13, color: "var(--hm-fg-muted)", textTransform: "uppercase" as const, letterSpacing: 1 }}>
          フレームワーク
        </h3>
        <RadioGroup
          name="backend-framework"
          value={value.framework ?? "spring-boot"}
          onChange={(v) => onChange({ ...value, framework: v as TechStackBackend["framework"] })}
          options={[
            { value: "spring-boot", label: "Spring Boot", description: "Java / Kotlin" },
            { value: "nestjs",      label: "NestJS",      description: "TypeScript" },
            { value: "express",     label: "Express",     description: "TypeScript" },
            { value: "fastapi",     label: "FastAPI",     description: "Python" },
            { value: "gin",         label: "Gin",         description: "Go" },
          ]}
        />
      </div>
      <div data-testid="backend-orm-section">
        <h3 style={{ margin: "0 0 12px", fontSize: 13, color: "var(--hm-fg-muted)", textTransform: "uppercase" as const, letterSpacing: 1 }}>
          ORM
        </h3>
        <RadioGroup
          name="backend-orm"
          // 選べないあいだは、どれも選択済みに見せない (Prisma が選ばれているように見えると、Java のプロジェクトに Prisma と誤解する)
          value={ormDisabled ? undefined : (value.orm ?? "prisma")}
          disabled={ormDisabled}
          onChange={(v) => onChange({ ...value, orm: v as TechStackBackend["orm"] })}
          options={[
            { value: "prisma",  label: "Prisma",  badge: "推奨", description: "TypeScript。コード生成の対象は NestJS。未設定のときも Prisma として扱う" },
            { value: "typeorm", label: "TypeORM", description: "TypeScript。コード生成の対象は NestJS" },
          ]}
        />
        {ormDisabled && (
          <div data-testid="backend-orm-note" style={{ fontSize: 12, color: "var(--hm-fg-muted)", marginTop: 8 }}>
            <i className="bi bi-info-circle" style={{ marginRight: 4 }} />
            ORM は、言語が TypeScript のときだけ選べます (対象外)。
          </div>
        )}
        {ormDisabled && value.orm !== undefined && (
          <div data-testid="backend-orm-leftover" style={{ fontSize: 12, marginTop: 8, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ color: "var(--hm-fg-2)" }}>ORM の指定 ({value.orm}) が残っています。この言語では使えません。</span>
            <button type="button" data-testid="backend-orm-clear" className="btn btn-sm btn-outline-secondary" onClick={clearOrm}>
              ORM の指定を外す
            </button>
          </div>
        )}
        {ormDisabled && droppedOrm !== null && value.orm === undefined && (
          <div data-testid="backend-orm-dropped" role="status" style={{ fontSize: 12, color: "var(--hm-fg-2)", marginTop: 8 }}>
            <i className="bi bi-info-circle" style={{ marginRight: 4 }} />
            言語を変えたので、ORM の指定 ({droppedOrm}) を外しました。TypeScript に戻したときは、もう一度選んでください。
          </div>
        )}
        {!ormDisabled && value.framework === "express" && (
          <div data-testid="backend-orm-express-note" style={{ fontSize: 12, color: "var(--hm-fg-muted)", marginTop: 8 }}>
            <i className="bi bi-info-circle" style={{ marginRight: 4 }} />
            Express では ORM を指定できますが、コード生成が対応しているのは NestJS だけです。
          </div>
        )}
      </div>
    </div>
  );
}

function DatabasePanel({
  value,
  onChange,
}: {
  value: TechStackDatabase;
  onChange: (v: TechStackDatabase) => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
      <div>
        <h3 style={{ margin: "0 0 12px", fontSize: 13, color: "var(--hm-fg-muted)", textTransform: "uppercase" as const, letterSpacing: 1 }}>
          データベース種別
        </h3>
        <RadioGroup
          name="database-type"
          value={value.type ?? "postgresql"}
          onChange={(v) => onChange({ ...value, type: v as TechStackDatabase["type"] })}
          options={[
            { value: "postgresql", label: "PostgreSQL" },
            { value: "mysql",      label: "MySQL" },
            { value: "sqlite",     label: "SQLite" },
            { value: "oracle",     label: "Oracle" },
            { value: "sqlserver",  label: "SQL Server" },
          ]}
        />
      </div>
      <div>
        <h3 style={{ margin: "0 0 12px", fontSize: 13, color: "var(--hm-fg-muted)", textTransform: "uppercase" as const, letterSpacing: 1 }}>
          バージョン (省略可)
        </h3>
        <input
          type="text"
          placeholder="例: 16, 8.0"
          value={value.version ?? ""}
          onChange={(e) => onChange({ ...value, version: e.target.value || undefined })}
          style={{
            background: "var(--hm-hover)",
            border: "1px solid var(--hm-border)",
            borderRadius: 6, padding: "8px 12px",
            color: "var(--hm-fg)", fontSize: 13, width: "100%",
            boxSizing: "border-box" as const,
          }}
        />
      </div>
    </div>
  );
}

function FrontendPanel({
  value,
  onChange,
}: {
  value: TechStackFrontend;
  onChange: (v: TechStackFrontend) => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
      <div>
        <h3 style={{ margin: "0 0 12px", fontSize: 13, color: "var(--hm-fg-muted)", textTransform: "uppercase" as const, letterSpacing: 1 }}>
          ライブラリ / テンプレート
        </h3>
        <RadioGroup
          name="frontend-library"
          value={value.library ?? "thymeleaf"}
          onChange={(v) => onChange({ ...value, library: v as TechStackFrontend["library"] })}
          options={[
            { value: "thymeleaf", label: "Thymeleaf", description: "Java / Kotlin サーバサイドテンプレート" },
            { value: "blade",     label: "Blade",     description: "PHP Laravel テンプレート" },
            { value: "react",     label: "React",     description: "SPA / SSR (Next.js, Vite)" },
            { value: "vue",       label: "Vue.js",    description: "SPA / SSR (Nuxt.js, Vite)" },
            { value: "none",      label: "なし",       description: "API のみ (REST/GraphQL)" },
          ]}
        />
      </div>
      <div>
        <h3 style={{ margin: "0 0 12px", fontSize: 13, color: "var(--hm-fg-muted)", textTransform: "uppercase" as const, letterSpacing: 1 }}>
          フレームワーク (省略可)
        </h3>
        <RadioGroup
          name="frontend-framework"
          value={value.framework ?? "none"}
          onChange={(v) => onChange({ ...value, framework: v as TechStackFrontend["framework"] })}
          options={[
            { value: "next",  label: "Next.js",  description: "React SSR / SSG" },
            { value: "nuxt",  label: "Nuxt.js",  description: "Vue.js SSR / SSG" },
            { value: "vite",  label: "Vite",     description: "React / Vue SPA" },
            { value: "none",  label: "なし" },
          ]}
        />
      </div>
    </div>
  );
}

function AuthPanel({
  value,
  onChange,
}: {
  value: TechStackAuth;
  onChange: (v: TechStackAuth) => void;
}) {
  return (
    <div>
      <h3 style={{ margin: "0 0 12px", fontSize: 13, color: "var(--hm-fg-muted)", textTransform: "uppercase" as const, letterSpacing: 1 }}>
        認証方式
      </h3>
      <RadioGroup
        name="auth-method"
        value={value.method ?? "session"}
        onChange={(v) => {
          // 前段の署名つきの印をやめたら、その方式だけの欄 (隠れる) も消す
          const { headerName: _h, jwks: _j, ...rest } = value;
          onChange(v === "signedHeader" ? { ...value, method: v } : { ...rest, method: v as TechStackAuth["method"] });
        }}
        options={[
          { value: "session", label: "セッション認証", description: "サーバサイドセッション (Spring Security 等)" },
          { value: "jwt",     label: "JWT",            description: "JSON Web Token (Stateless)" },
          { value: "oauth2",  label: "OAuth 2.0",      description: "外部 IdP 連携 (Google, GitHub 等)" },
          { value: "saml",    label: "SAML",           description: "エンタープライズ SSO" },
          { value: "signedHeader", label: "前段の署名つきの印", description: "逆プロキシが要求ごとに付ける署名つきのヘッダー (JWT) で、人とアプリを見分ける" },
          { value: "none",    label: "なし",            description: "認証不要" },
        ]}
      />
      {value.method === "signedHeader" && (
        <div style={{ display: "grid", gap: 8, marginTop: 12, maxWidth: 560 }}>
          <label>
            印を載せるヘッダーの名前
            <input
              className="form-control form-control-sm"
              aria-label="印を載せるヘッダーの名前"
              value={value.headerName ?? ""}
              onChange={(e) => onChange({ ...value, headerName: e.target.value || undefined })}
              onBlur={(e) => onChange({ ...value, headerName: e.target.value.trim() || undefined })}
              placeholder="例: Tsunagi-Identity"
            />
          </label>
          <label>
            公開鍵 (JWKS) の置き場所
            <input
              className="form-control form-control-sm"
              aria-label="公開鍵 (JWKS) の置き場所"
              value={value.jwks ?? ""}
              onChange={(e) => onChange({ ...value, jwks: e.target.value || undefined })}
              onBlur={(e) => onChange({ ...value, jwks: e.target.value.trim() || undefined })}
              placeholder="例: https://auth.example/.well-known/jwks.json か /etc/app/jwks.json"
            />
          </label>
        </div>
      )}
    </div>
  );
}

function DeploymentPanel({
  value,
  onChange,
}: {
  value: TechStackDeployment;
  onChange: (v: TechStackDeployment) => void;
}) {
  return (
    <div>
      <h3 style={{ margin: "0 0 12px", fontSize: 13, color: "var(--hm-fg-muted)", textTransform: "uppercase" as const, letterSpacing: 1 }}>
        デプロイターゲット
      </h3>
      <RadioGroup
        name="deployment-target"
        value={value.target ?? "docker"}
        onChange={(v) => onChange({ ...value, target: v as TechStackDeployment["target"] })}
        options={[
          { value: "docker",     label: "Docker",        description: "コンテナ (docker-compose / K8s)" },
          { value: "kubernetes", label: "Kubernetes",    description: "K8s クラスター" },
          { value: "cloud-run",  label: "Cloud Run",     description: "Google Cloud Run (Serverless コンテナ)" },
          { value: "lambda",     label: "AWS Lambda",    description: "Serverless Function" },
          { value: "vm",         label: "VM / オンプレ", description: "仮想マシンまたはオンプレミス" },
        ]}
      />
    </div>
  );
}

// ── サマリ行 ──────────────────────────────────────────────────────────────────

function SummarySection({ label, lines }: { label: string; lines: string[] }) {
  const nonEmpty = lines.filter(Boolean);
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontSize: 11, color: "var(--hm-fg-faint)", textTransform: "uppercase" as const, letterSpacing: 1, marginBottom: 4 }}>
        {label}
      </div>
      {nonEmpty.length === 0 ? (
        <div style={{ fontSize: 12, color: "var(--hm-fg-faint)", fontStyle: "italic" }}>(未設定)</div>
      ) : (
        nonEmpty.map((line, i) => (
          <div key={i} style={{ fontSize: 12, color: "var(--hm-fg-2)" }}>{line}</div>
        ))
      )}
    </div>
  );
}

// ── メインビュー ───────────────────────────────────────────────────────────────

export function TechStackView() {
  const [activeCategory, setActiveCategory] = useState<CategoryId>("designer");
  const [techStack, setTechStack] = useState<HarmonyTechStack>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useTransientState<boolean>(false, 2000);

  const violations = validateTechStackConstraints(techStack);
  const hasViolations = violations.length > 0;

  useEffect(() => {
    let cancelled = false;
    loadRawProject().then((raw) => {
      if (!cancelled) {
        setTechStack(raw.techStack ?? {});
        setLoading(false);
      }
    }).catch(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  const handleSave = useCallback(async () => {
    if (hasViolations || saving) return;
    setSaving(true);
    setSaveSuccess(false);
    try {
      await saveTechStack(techStack);
      setSaveSuccess(true);
    } catch (e) {
      console.error("[TechStackView] save failed", e);
    } finally {
      setSaving(false);
    }
  }, [techStack, hasViolations, saving, setSaveSuccess]);

  const updateDesigner   = useCallback((d: TechStackDesigner)   => setTechStack((ts) => ({ ...ts, designer:   d })), []);
  const updateBackend    = useCallback((b: TechStackBackend)    => setTechStack((ts) => ({ ...ts, backend:    b })), []);
  const updateDatabase   = useCallback((db: TechStackDatabase)  => setTechStack((ts) => ({ ...ts, database:   db })), []);
  const updateFrontend   = useCallback((f: TechStackFrontend)   => setTechStack((ts) => ({ ...ts, frontend:   f })), []);
  const updateAuth       = useCallback((a: TechStackAuth)       => setTechStack((ts) => ({ ...ts, auth:       a })), []);
  const updateDeployment = useCallback((dep: TechStackDeployment) => setTechStack((ts) => ({ ...ts, deployment: dep })), []);

  const activeCategory_ = CATEGORIES.find((c) => c.id === activeCategory);

  if (loading) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", color: "var(--hm-fg-muted)" }}>
        <i className="bi bi-hourglass-split" style={{ marginRight: 8 }} />
        読み込み中...
      </div>
    );
  }

  return (
    <div style={{
      display: "flex", height: "100%", overflow: "hidden",
      background: "var(--bg-color, #1a1a1a)",
      color: "var(--text-color, #f0f0f0)",
      fontFamily: "system-ui, sans-serif",
    }}>
      {/* 左ペイン: カテゴリツリー */}
      <div className="tsv-cats" style={{
        width: 220, flexShrink: 0,
        borderRight: "1px solid var(--hm-border)",
        background: "var(--hm-surface-2)",
        display: "flex", flexDirection: "column", paddingTop: 8,
      }}>
        <div style={{ padding: "8px 16px", fontSize: 11, color: "var(--hm-fg-faint)", textTransform: "uppercase" as const, letterSpacing: 1 }}>
          カテゴリ
        </div>
        {CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            onClick={() => setActiveCategory(cat.id)}
            style={{
              display: "flex", alignItems: "center", gap: 10,
              padding: "10px 16px",
              border: "none",
              borderLeft: `3px solid ${activeCategory === cat.id ? "var(--hm-accent)" : "transparent"}`,
              background: activeCategory === cat.id ? "var(--hm-accent-soft)" : "transparent",
              color: activeCategory === cat.id ? "var(--hm-fg)" : "var(--hm-fg-muted)",
              cursor: "pointer", fontSize: 13, textAlign: "left" as const,
              transition: "background 0.15s, color 0.15s",
            }}
          >
            <i className={`bi ${cat.icon}`} style={{ width: 16, flexShrink: 0 }} />
            {cat.label}
          </button>
        ))}
      </div>

      {/* 中央: 選択カテゴリのフォーム */}
      <div style={{ flex: 1, overflow: "auto", padding: "24px 28px" }}>
        <div data-testid="techstack-presets" style={{ marginBottom: 20, display: "flex", flexDirection: "column", gap: 6 }}>
          <label style={{ fontSize: 12, color: "var(--hm-fg-muted)" }} htmlFor="techstack-preset">プリセットから始める (バックエンド・DB・フロントエンド・認証・デプロイをまとめて入れます。保存するまで確定しません)</label>
          <select id="techstack-preset" value="" onChange={(e) => { const p = TECH_STACK_PRESETS.find((x) => x.id === e.target.value); if (p) setTechStack((ts) => applyPreset(ts, p)); }}
            style={{ maxWidth: 520, padding: "5px 8px", borderRadius: 6, border: "1px solid var(--hm-border-strong)", background: "var(--hm-surface)", color: "var(--hm-fg)", fontSize: 13 }} data-testid="techstack-preset-select">
            <option value="">(選ぶ)</option>
            {TECH_STACK_PRESETS.map((p) => <option key={p.id} value={p.id} title={p.description}>{p.label}</option>)}
          </select>
        </div>
        <h2 style={{ margin: "0 0 20px", fontSize: 17, display: "flex", alignItems: "center", gap: 8 }}>
          {activeCategory_ && <i className={`bi ${activeCategory_.icon}`} />}
          {activeCategory_?.label}
        </h2>
        {activeCategory === "designer"   && <DesignerPanel   value={techStack.designer   ?? {}} onChange={updateDesigner}   />}
        {activeCategory === "backend"    && <BackendPanel    value={techStack.backend    ?? {}} onChange={updateBackend}    />}
        {activeCategory === "database"   && <DatabasePanel   value={techStack.database   ?? {}} onChange={updateDatabase}   />}
        {activeCategory === "frontend"   && <FrontendPanel   value={techStack.frontend   ?? {}} onChange={updateFrontend}   />}
        {activeCategory === "auth"       && <AuthPanel       value={techStack.auth       ?? {}} onChange={updateAuth}       />}
        {activeCategory === "deployment" && <DeploymentPanel value={techStack.deployment ?? {}} onChange={updateDeployment} />}

        {/* 保存ボタン */}
        <div style={{ marginTop: 32, display: "flex", alignItems: "center", gap: 12 }}>
          <button
            type="button"
            onClick={() => { void handleSave(); }}
            disabled={hasViolations || saving}
            style={{
              padding: "8px 20px", borderRadius: 6, border: "none",
              background: (hasViolations || saving) ? "var(--hm-surface-4)" : "var(--hm-accent-solid)",
              color: (hasViolations || saving) ? "var(--hm-fg-faint)" : "var(--hm-on-solid)",
              cursor: (hasViolations || saving) ? "not-allowed" : "pointer",
              fontSize: 13, fontWeight: 500, transition: "background 0.15s",
            }}
          >
            {saving
              ? <><i className="bi bi-hourglass-split" style={{ marginRight: 6 }} />保存中...</>
              : <><i className="bi bi-save" style={{ marginRight: 6 }} />保存</>}
          </button>
          {saveSuccess && (
            <span style={{ color: "color-mix(in srgb, var(--hm-hue-green) 80%, var(--hm-fg))", fontSize: 13 }}>
              <i className="bi bi-check-circle" style={{ marginRight: 4 }} />保存しました
            </span>
          )}
          {hasViolations && (
            <span style={{ color: "color-mix(in srgb, var(--hm-hue-red) 80%, var(--hm-fg))", fontSize: 13 }}>
              <i className="bi bi-exclamation-triangle" style={{ marginRight: 4 }} />
              制約違反があるため保存できません
            </span>
          )}
        </div>
      </div>

      {/* 右ペイン: 選択サマリ + 制約違反 (スマホの幅では出さない。同じ選択は左と中に出ている。#1858) */}
      <div className="tsv-summary" style={{
        width: 260, flexShrink: 0,
        borderLeft: "1px solid var(--hm-border)",
        padding: 16, overflow: "auto",
        background: "var(--hm-surface-2)",
      }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: "var(--hm-fg-muted)", textTransform: "uppercase" as const, letterSpacing: 1, marginBottom: 14 }}>
          現在の選択
        </div>
        <SummarySection label="デザイナー" lines={[
          techStack.designer?.cssFramework ? `CSS: ${techStack.designer.cssFramework}`       : "",
        ]} />
        <SummarySection label="バックエンド" lines={[
          techStack.backend?.language  ? `言語: ${techStack.backend.language}`              : "",
          techStack.backend?.framework ? `FW: ${techStack.backend.framework}`               : "",
          techStack.backend?.orm ? `ORM: ${techStack.backend.orm}`
            : techStack.backend?.language === "typescript" ? "ORM: prisma (既定)"          : "",
        ]} />
        <SummarySection label="データベース" lines={[
          techStack.database?.type    ? `種別: ${techStack.database.type}`                  : "",
          techStack.database?.version ? `バージョン: ${techStack.database.version}`          : "",
        ]} />
        <SummarySection label="フロントエンド" lines={[
          techStack.frontend?.library   ? `ライブラリ: ${techStack.frontend.library}`       : "",
          techStack.frontend?.framework ? `FW: ${techStack.frontend.framework}`             : "",
        ]} />
        <SummarySection label="認証" lines={[
          techStack.auth?.method ? `方式: ${techStack.auth.method}` : "",
        ]} />
        <SummarySection label="デプロイ" lines={[
          techStack.deployment?.target ? `ターゲット: ${techStack.deployment.target}` : "",
        ]} />

        {/* 制約違反 */}
        {hasViolations && (
          <div style={{ marginTop: 16 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: "color-mix(in srgb, var(--hm-hue-red) 80%, var(--hm-fg))", textTransform: "uppercase" as const, letterSpacing: 1, marginBottom: 8 }}>
              <i className="bi bi-exclamation-triangle" style={{ marginRight: 4 }} />
              制約違反
            </div>
            {violations.map((v, i) => (
              <div
                key={i}
                style={{
                  background: "color-mix(in srgb, var(--hm-hue-red) 10%, transparent)",
                  border: "1px solid rgba(220,53,69,0.3)",
                  borderRadius: 4, padding: "8px 10px", marginBottom: 8, fontSize: 12,
                }}
              >
                <div style={{ color: "color-mix(in srgb, var(--hm-hue-red) 70%, var(--hm-fg))", fontWeight: 500, marginBottom: 2 }}>{v.field}</div>
                <div style={{ color: "var(--hm-fg-2)" }}>{v.message}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
