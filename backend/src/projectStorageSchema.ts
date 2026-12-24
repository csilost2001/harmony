/**
 * projectStorageSchema.ts
 * 設計の JSON Schema 検証 (拡張ファイル・処理フロー / 画面 / テーブルの AJV validator) と、保存時の検査マーカーの除去。
 * #1611 で projectStorage.ts から分けた (外から見える export は projectStorage.ts が再 export する)。
 */
import fs from "fs/promises";
import path from "path";
import type { ErrorObject, ValidateFunction } from "ajv";
import { buildHarmonyAjv } from "@harmony/shared";
import { selectAjvErrors } from "./ajvMessages.js";
import { SCHEMAS_DIR } from "./storageCore.js";


export const EXTENSION_FILE_NAMES = {
  steps: "steps.json",
  fieldTypes: "field-types.json",
  triggers: "triggers.json",
  dbOperations: "db-operations.json",
  responseTypes: "response-types.json",
} as const;

export type ExtensionFileKind = keyof typeof EXTENSION_FILE_NAMES;

/**
 * ExtensionFileKind → v3 統合 schema (extensions.v3.schema.json) の対応 sub-property 名。
 *
 * 旧 split schema (`extensions-<slug>.schema.json`) は v3 で `extensions.v3.schema.json` 単一に
 * 統合され (#955)、 5 種別のフィールド名は schema 上で改名された:
 *   - steps         → stepKinds       (object: { <StepName>: CustomStepKind })
 *   - fieldTypes    → fieldTypes      (array of CustomFieldType)
 *   - triggers      → actionTriggers  (array of CustomActionTrigger)
 *   - dbOperations  → dbOperations    (array of CustomDbOperation)
 *   - responseTypes → responseTypes   (object: { <TypeName>: CustomResponseType })
 *
 * data/extensions/<file>.json は旧 file 単位 + 旧キー名 (`triggers` 等) を保持する。
 * 個別 file の AJV 検証時は v3 schema の対応 sub-schema を抜き出し、 旧キー名で wrap した
 * fileSchema を動的構築して compile する。
 */
function kindToV3Key(kind: ExtensionFileKind): string {
  switch (kind) {
    case "steps":         return "stepKinds";
    case "fieldTypes":    return "fieldTypes";
    case "triggers":      return "actionTriggers";
    case "dbOperations":  return "dbOperations";
    case "responseTypes": return "responseTypes";
  }
}

/** ExtensionFileKind → 旧 file 形式の root key 名 (data/extensions/<file>.json の中身の key) */
function kindToFileKey(kind: ExtensionFileKind): string {
  switch (kind) {
    case "steps":         return "steps";
    case "fieldTypes":    return "fieldTypes";
    case "triggers":      return "triggers";
    case "dbOperations":  return "dbOperations";
    case "responseTypes": return "responseTypes";
  }
}

/** Ajv インスタンスとバリデーター関数のモジュールレベルキャッシュ (#455 / #955 / #1141 / #1188)。
 * v3 統合 schema (#955) は draft 2020-12 のため Ajv2020 を使用。
 * 共通設定 (strict: false / allErrors / discriminator / addFormats) は buildHarmonyAjv で集約 (#1188) */
const _ajv = buildHarmonyAjv();
let _v3SchemasRegistered = false;
const _validatorCache = new Map<ExtensionFileKind, ValidateFunction>();

/** Entity (ProcessFlow / Screen / Table) AJV validator のキャッシュ (#1141 F-2) */
export type EntityKind = "processFlow" | "screen" | "table";
const _entityValidatorCache = new Map<EntityKind, ValidateFunction>();

/**
 * v3 統合 schema (extensions.v3 / common.v3 + entity schemas) を ajv に登録する (#955 / #1141)。
 * extensions.v3 → common.v3 への外部 $ref を解決可能にするため、 両方を addSchema する。
 * #1141 F-2: process-flow.v3 / screen.v3 / table.v3 も同 ajv インスタンスに登録し、
 * `writeProcessFlow` / `writeScreen` / `writeTable` 経路から AJV 検証可能にする。
 *
 * 同 $id の重複登録を回避するため、 ajv.getSchema で既存確認してから追加する。
 * (他 validator や別呼び出し経路で既に登録済みの場合がある)
 */
async function ensureV3SchemasRegistered(): Promise<void> {
  if (_v3SchemasRegistered) return;
  const filesToRegister = [
    "common.v3.schema.json",
    "extensions.v3.schema.json",
    "screen-item.v3.schema.json", // screen.v3 から参照される (#1141)
    "process-flow.v3.schema.json",
    "screen.v3.schema.json",
    "table.v3.schema.json",
  ];
  for (const fileName of filesToRegister) {
    const text = await fs.readFile(path.join(SCHEMAS_DIR, "v3", fileName), "utf-8");
    const schema = JSON.parse(text) as { $id?: string };
    if (schema.$id && !_ajv.getSchema(schema.$id)) {
      _ajv.addSchema(schema);
    }
  }
  _v3SchemasRegistered = true;
}

/** Entity 種別 → v3 schema $id 対応 (#1141 F-2) */
function entityKindToSchemaId(kind: EntityKind): string {
  switch (kind) {
    case "processFlow":
      return "https://raw.githubusercontent.com/csilost2001/harmony/main/schemas/v3/process-flow.v3.schema.json";
    case "screen":
      return "https://raw.githubusercontent.com/csilost2001/harmony/main/schemas/v3/screen.v3.schema.json";
    case "table":
      return "https://raw.githubusercontent.com/csilost2001/harmony/main/schemas/v3/table.v3.schema.json";
  }
}

/**
 * Entity (ProcessFlow / Screen / Table) AJV validator を取得 (#1141 F-2)。
 * 同 ajv インスタンスに addSchema 済みの v3 schema を $id 経由で取り出す。
 */
async function getEntityValidator(kind: EntityKind): Promise<ValidateFunction> {
  const cached = _entityValidatorCache.get(kind);
  if (cached) return cached;
  await ensureV3SchemasRegistered();
  const validator = _ajv.getSchema(entityKindToSchemaId(kind));
  if (!validator) {
    throw new Error(`v3 schema for entity ${kind} not registered`);
  }
  _entityValidatorCache.set(kind, validator);
  return validator;
}

/**
 * Entity を AJV 検証し、違反の一覧を返す (読み取りだけ。設計の原本は書き換えない)。
 * draft-state policy: 違反があっても保存は妨げず、「要確認」として読み込み時に示す
 * (以前は違反を authoring.markers に書き込んでいたが、機械が出した警告で原本が汚れるのでやめた)。
 */
export async function validateEntitySchema(kind: EntityKind, data: unknown): Promise<ErrorObject[]> {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return [];
  const validate = await getEntityValidator(kind);
  if (validate(data)) return [];
  const errors = validate.errors ?? [];
  return selectAjvErrors(kind === "processFlow" ? await refineStepErrors(data as Record<string, unknown>, errors) : errors);
}

/**
 * 画面・テーブル・処理フロー以外の設計 (ファイル 1 つが 1 件) の種類 → スキーマのファイル (#1638)。
 * 点検 (check_design / check-design.mjs) は、これらもスキーマで検査する。
 */
export const DOC_SCHEMA_FILES = {
  sequence: "sequence.v3.schema.json",
  view: "view.v3.schema.json",
  viewDefinition: "view-definition.v3.schema.json",
  pageLayout: "page-layout.v3.schema.json",
  businessFlow: "business-flow.v3.schema.json",
  report: "report.v3.schema.json",
} as const;
export type DocSchemaKind = keyof typeof DOC_SCHEMA_FILES;

const _schemaIdByFile = new Map<string, string>();
let _allSchemasRegistered = false;
/** schemas/v3 と schemas/v3/generic-definitions のスキーマをすべて登録する (同じ $id は登録し直さない) */
async function ensureAllSchemasRegistered(): Promise<void> {
  if (_allSchemasRegistered) return;
  await ensureV3SchemasRegistered();
  for (const sub of ["", "generic-definitions"]) {
    const dir = path.join(SCHEMAS_DIR, "v3", sub);
    for (const f of (await fs.readdir(dir)).filter((n) => n.endsWith(".schema.json")).sort()) {
      const schema = JSON.parse(await fs.readFile(path.join(dir, f), "utf-8")) as { $id?: string };
      if (!schema.$id) continue;
      _schemaIdByFile.set(sub ? `${sub}/${f}` : f, schema.$id);
      if (!_ajv.getSchema(schema.$id)) _ajv.addSchema(schema);
    }
  }
  _allSchemasRegistered = true;
}

export async function validateBySchemaFile(file: string, data: unknown): Promise<ErrorObject[] | null> {
  await ensureAllSchemasRegistered();
  const id = _schemaIdByFile.get(file);
  const validate = id ? _ajv.getSchema(id) : undefined;
  if (!validate) return null;
  return validate(data) ? [] : [...(validate.errors ?? [])];
}

/** シーケンス・DB ビュー・ビュー定義・ページレイアウト・業務フロー・帳票を、スキーマで検査する (読み取りだけ) */
export async function validateDocSchema(kind: DocSchemaKind, data: unknown): Promise<ErrorObject[]> {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return [];
  return selectAjvErrors((await validateBySchemaFile(DOC_SCHEMA_FILES[kind], data)) ?? []);
}

/**
 * 汎用定義を、共通の形 (generic-definition.v3) と種類ごとのスキーマの両方で検査する (読み取りだけ)。
 * 種類 (フォルダの名前) のスキーマが無ければ null (知らない種類)。
 */
export async function validateGenericDefinitionSchema(kind: string, data: unknown): Promise<ErrorObject[] | null> {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return [];
  const own = await validateBySchemaFile(`generic-definitions/${kind}.v3.schema.json`, data);
  if (own === null) return null;
  const parent = (await validateBySchemaFile("generic-definition.v3.schema.json", data)) ?? [];
  const seen = new Set<string>();
  const merged = [...parent, ...own].filter((e) => {
    const key = `${e.instancePath}|${e.keyword}|${JSON.stringify(e.params)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return selectAjvErrors(merged);
}

const STEP_LIST_KEYS =["steps", "subSteps", "onCommit", "onRollback", "onApproved", "onRejected", "onTimeout"] as const;

/** 処理フローの全工程を (JSON ポインタ, 工程) で集める。入れ子の置き場所はすべて (shared の stepChildLists と同じ) */
function collectStepSubjects(doc: Record<string, unknown>): Array<{ path: string; step: Record<string, unknown> }> {
  const out: Array<{ path: string; step: Record<string, unknown> }> = [];
  const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const walk = (list: unknown, p: string): void => {
    if (!Array.isArray(list)) return;
    list.forEach((st, i) => {
      if (!isRec(st)) return;
      const sp = `${p}/${i}`;
      out.push({ path: sp, step: st });
      for (const k of STEP_LIST_KEYS) walk(st[k], `${sp}/${k}`);
      if (Array.isArray(st.branches)) st.branches.forEach((b, bi) => { if (isRec(b)) walk(b.steps, `${sp}/branches/${bi}/steps`); });
      if (isRec(st.elseBranch)) walk(st.elseBranch.steps, `${sp}/elseBranch/steps`);
      if (isRec(st.inlineBranch)) { walk(st.inlineBranch.ok, `${sp}/inlineBranch/ok`); walk(st.inlineBranch.ng, `${sp}/inlineBranch/ng`); }
      const oc = isRec(st.errorHandling) ? st.errorHandling.outcomes : undefined;
      if (isRec(oc)) for (const [key, spec] of Object.entries(oc)) if (isRec(spec)) walk(spec.sideEffects, `${sp}/errorHandling/outcomes/${key}/sideEffects`);
    });
  };
  if (Array.isArray(doc.actions)) doc.actions.forEach((a, i) => { if (a && typeof a === "object") walk((a as Record<string, unknown>).steps, `/actions/${i}/steps`); });
  return out;
}

let _stepKindToDef: Map<string, string> | undefined;
/** 工程の種類 (kind) → スキーマの定義名 (Step の oneOf から) */
function stepKindToDef(schema: { $defs?: Record<string, { oneOf?: Array<{ $ref?: string }>; allOf?: Array<{ properties?: { kind?: { const?: string } } }> }> }): Map<string, string> {
  if (_stepKindToDef) return _stepKindToDef;
  const m = new Map<string, string>();
  for (const r of schema.$defs?.Step?.oneOf ?? []) {
    const name = r.$ref?.replace("#/$defs/", "");
    const c = name ? schema.$defs?.[name]?.allOf?.map((p) => p.properties?.kind?.const).find((x) => typeof x === "string") : undefined;
    if (name && c) m.set(c, name);
  }
  return (_stepKindToDef = m);
}

/**
 * 工程のスキーマ違反を、**その工程の種類の定義に対してだけ**検査し直した違反に置き換える。
 * 工程 (Step) は 26 種類の oneOf で、そのまま検査すると、必須の項目が 1 つ足りないだけで、ほかの 25 種類の枝の違反が 100 件以上並び、本当の原因が埋もれる。
 * 種類 (kind) がどの定義にもない (綴り間違い) 工程は、kind の違反を 1 件だけにする。
 */
async function refineStepErrors(doc: Record<string, unknown>, errors: ErrorObject[]): Promise<ErrorObject[]> {
  const subjects = collectStepSubjects(doc).sort((a, b) => b.path.length - a.path.length); // 深い方から当てる
  if (!subjects.length) return errors;
  const ownerOf = (ip: string) => subjects.find((s) => ip === s.path || ip.startsWith(`${s.path}/`));
  const rootSchemaId = entityKindToSchemaId("processFlow");
  const rootValidate = _ajv.getSchema(rootSchemaId);
  const schema = rootValidate?.schema as Parameters<typeof stepKindToDef>[0] | undefined;
  if (!schema) return errors;
  const kept: ErrorObject[] = [];
  const touched = new Map<string, (typeof subjects)[number]>();
  for (const e of errors) {
    const o = ownerOf(e.instancePath);
    if (!o) kept.push(e); else touched.set(o.path, o);
  }
  if (!touched.size) return errors;
  const map = stepKindToDef(schema);
  for (const o of touched.values()) {
    const k = o.step.kind;
    const def = typeof k === "string" ? map.get(k) ?? (k.includes(":") ? "ExtensionStep" : undefined) : undefined;
    // 失敗系の結果ごとの副作用 (errorHandling.outcomes.*.sideEffects) は、return 以外の工程 (NonReturnStep)
    if (k === "return" && /\/sideEffects\/\d+$/.test(o.path)) {
      kept.push({ instancePath: `${o.path}/kind`, schemaPath: "#/properties/kind/const", keyword: "const", params: { allowedValue: "return 以外の工程" }, message: "must be equal to constant" } as ErrorObject);
      continue;
    }
    const v = def ? _ajv.getSchema(`${rootSchemaId}#/$defs/${def}`) : undefined;
    if (!v) {
      kept.push({ instancePath: `${o.path}/kind`, schemaPath: "#/properties/kind/const", keyword: "const", params: { allowedValue: [...map.keys()].join(" | ") }, message: "must be equal to constant" } as ErrorObject);
      continue;
    }
    if (v(o.step)) continue; // この工程自体は合っている (違反は、入れ子の工程にある)
    for (const e2 of v.errors ?? []) {
      const ip = `${o.path}${e2.instancePath}`;
      if (ownerOf(ip) !== o) continue; // 入れ子の工程の違反は、その工程の検査で出す
      kept.push({ ...e2, instancePath: ip });
    }
  }
  return kept;
}

/**
 * 設計の原本から、ツールが付けた検査の警告マーカー (kind="validator") を取り除く (保存時)。
 * 検査の結果は読み込み時に計算して示すので、原本には残さない。人と AI のマーカーには触れない。
 */
export function stripValidatorMarkers(data: unknown): void {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return;
  const obj = data as Record<string, unknown>;
  const authoring = obj.authoring;
  if (typeof authoring !== "object" || authoring === null || Array.isArray(authoring)) return;
  const a = authoring as Record<string, unknown>;
  if (!Array.isArray(a.markers)) return;
  const kept = (a.markers as Array<Record<string, unknown>>).filter((m) => !(m && typeof m === "object" && m.kind === "validator"));
  if (kept.length === (a.markers as unknown[]).length) return;
  if (kept.length > 0) a.markers = kept; else delete a.markers;
  if (Object.keys(a).length === 0) delete obj.authoring;
}

/**
 * 個別 file 用 AJV validator を取得する (#955)。
 *
 * extensions.v3.schema.json の `allOf[*].properties[<v3Key>]` を抜き出して、
 * 旧 file root 形式 `{ namespace: string, <fileKey>: <subSchema> }` で wrap した
 * fileSchema を動的構築 → compile する。
 */
async function getExtensionValidator(kind: ExtensionFileKind): Promise<ValidateFunction> {
  if (_validatorCache.has(kind)) return _validatorCache.get(kind)!;
  await ensureV3SchemasRegistered();

  const v3SchemaText = await fs.readFile(
    path.join(SCHEMAS_DIR, "v3", "extensions.v3.schema.json"),
    "utf-8",
  );
  const v3Schema = JSON.parse(v3SchemaText) as {
    allOf?: Array<{ properties?: Record<string, unknown> }>;
    $defs?: Record<string, unknown>;
  };
  const v3Key = kindToV3Key(kind);
  const fileKey = kindToFileKey(kind);
  const propsHolder = v3Schema.allOf?.find((s) => s.properties);
  const subSchema = propsHolder?.properties?.[v3Key];
  if (!subSchema) {
    throw new Error(
      `extensions.v3.schema.json に ${v3Key} (kind=${kind}) が定義されていません`,
    );
  }

  // 個別 file 用 schema: root は { namespace, <fileKey>: <subSchema> }。
  // $defs は v3 schema からコピーして相対 $ref (#/$defs/CustomXxx) を解決可能にする。
  // $id は extensions.v3.schema.json と同 directory に配置される URL を仮設定し、
  // common.v3.schema.json への relative $ref を ajv が同 directory から解決可能にする。
  // (common.v3 自体は ensureV3SchemasRegistered で addSchema 登録済み)
  const fileSchema = {
    $id: `https://raw.githubusercontent.com/csilost2001/harmony/main/schemas/v3/extensions-${kind}-file.v3.schema.json`,
    type: "object" as const,
    additionalProperties: false,
    required: ["namespace", fileKey],
    properties: {
      namespace: { type: "string", pattern: "^([a-z][a-z0-9-]{0,29})?$" },
      [fileKey]: subSchema,
    },
    $defs: v3Schema.$defs ?? {},
  };

  const validator = _ajv.compile(fileSchema);
  _validatorCache.set(kind, validator);
  return validator;
}

/** extensions/*.json の JSON Schema 検証 (#455) */
export async function validateExtensionFile(kind: ExtensionFileKind, data: unknown): Promise<void> {
  const validate = await getExtensionValidator(kind);
  if (!validate(data)) {
    throw new Error(
      `extensions/${kind}.json schema 違反: ${_ajv.errorsText(validate.errors)}`
    );
  }
}
