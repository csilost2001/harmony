/**
 * rename の主ファイル path 解決 (from / to の計算と design.json の同伴)。
 * renameEntity.ts から #1611 で分けた (動きは変えていない。公開の export は renameEntity.ts から出し直す)。
 */
import { readScreenEntity, resolveScreenEditorKind } from "./projectStorage.js";
import type { RenameEntityType } from "./renameTypes.js";
import { ENTITY_PRIMARY_DIR } from "./renameCommon.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { PROCESS_FLOW_LEGACY_DIR } from "./renameEntityConsts.js";
import { fileExists, isPlainObject } from "./renameEntityHelpers.js";
import { collectionEntryFile, isCollectionSplitAt } from "./collectionStorage.js";
import { ER_LAYOUT_DEF, SCREEN_FLOW_POSITIONS_DEF } from "@harmony/shared";

// ── 主ファイル path 解決 (rename の from / to 計算 + design.json 同伴) ─────────

interface PrimaryFilePlan {
  /** dataRoot 配下の絶対 path (from / to) */
  from: string;
  to: string;
  /**
   * Phase J Should-fix SF-δ (#1298 round 4 Antigravity SF-3): plan の役割識別。
   * - "primary": 主 entity ファイル (writeEntityById 経由で write 済、execute 部は touch しない)
   * - "companion": 主 entity に随伴する raw ファイル (.design.json / puck-data.json 等)。
   *   execute 部は本 kind のみを iterate して raw copy する。
   *   将来 companion 追加時も `planFileRenames` 1 箇所変更すれば execute も追従する。
   * - "delete-only": from === to で削除のみ (legacy ProcessFlow の actions/<id>.json 等)
   */
  kind: "primary" | "companion" | "delete-only";
}

/**
 * rename 対象の主ファイル + sub-file (design 等) の (from, to) ペア配列を返す。
 *
 * 注: ProcessFlow legacy actions/<id>.json も存在すれば rename 対象に含める。
 */
export async function planFileRenames(
  entityType: RenameEntityType, oldId: string, newId: string, dataRoot: string, root: string,
): Promise<PrimaryFilePlan[]> {
  const plans: PrimaryFilePlan[] = [];
  const dir = path.join(dataRoot, ENTITY_PRIMARY_DIR[entityType]);

  if (entityType === "processFlow") {
    // 主 (current): process-flows/<id>.json
    const currentFrom = path.join(dir, `${oldId}.json`);
    if (await fileExists(currentFrom)) {
      plans.push({ from: currentFrom, to: path.join(dir, `${newId}.json`), kind: "primary" });
    }
    // legacy: actions/<id>.json
    //
    // Phase G M-2 (Codex round 2): legacy rename は to を **canonical 移行** とする。
    // 理由: writeProcessFlow(newId, ...) は両 candidate 不在 → canonical (`process-flows/`)
    // に書く実装のため、to を `actions/<newId>.json` のままにすると plan と実 write 先が
    // 乖離して undo orphan を生む。canonical 化により plan / 実 write / undo restore が整合。
    // undo 時は actions/<oldId>.json に restore + process-flows/<newId>.json を unlink する。
    const legacyDir = path.join(dataRoot, PROCESS_FLOW_LEGACY_DIR);
    const legacyFrom = path.join(legacyDir, `${oldId}.json`);
    if (await fileExists(legacyFrom)) {
      // currentFrom 同名が両方ある場合は currentFrom rename plan が既に同 to を持つため、
      // legacy → canonical の to は currentFrom と衝突。実運用ではどちらか片方のみ存在する
      // (writeProcessFlow が既存 path に書くため) が、defense-in-depth で同 to の場合は
      // legacy plan 側を「delete-only plan」として記録し、commit phase の strictUnlink で
      // 確実に削除されるようにする (Phase I round 3+4 Nit N-2 = Opus round 4 N-2)。
      //
      // delete-only plan の判別: `to` 値が canonical path と等しい場合は plan に追加しても
      // strictUnlink loop で legacyFrom を消すだけ。writeEntityById は newId 1 件のみ書くため
      // 二重書込みは起こらない (canonical to は currentFrom plan で既に予約済)。
      const canonicalTo = path.join(dir, `${newId}.json`);
      const alreadyPlanned = plans.some((p) => p.to === canonicalTo);
      if (!alreadyPlanned) {
        // 未 primary plan: legacy が primary になる (writeProcessFlow が canonical 側に書く)
        plans.push({ from: legacyFrom, to: canonicalTo, kind: "primary" });
      } else {
        // Phase I N-2: delete-only plan として legacy を必ず削除する (orphan 防止)
        plans.push({ from: legacyFrom, to: legacyFrom, kind: "delete-only" });
      }
    }
    return plans;
  }

  // 通常 entity: <dir>/<id>.json
  const primaryFrom = path.join(dir, `${oldId}.json`);
  if (await fileExists(primaryFrom)) {
    plans.push({ from: primaryFrom, to: path.join(dir, `${newId}.json`), kind: "primary" });
  }
  // screen / pageLayout は <id>.design.json も rename 対象 (companion file)
  if (entityType === "screen" || entityType === "pageLayout") {
    const designFrom = path.join(dir, `${oldId}.design.json`);
    if (await fileExists(designFrom)) {
      plans.push({
        from: designFrom,
        to: path.join(dir, `${newId}.design.json`),
        kind: "companion",
      });
    }
    const componentsFrom = path.join(dir, `${oldId}.components.html`);
    if (await fileExists(componentsFrom)) {
      plans.push({
        from: componentsFrom,
        to: path.join(dir, `${newId}.components.html`),
        kind: "companion",
      });
    }
    const prefix = `${oldId}.`;
    try {
      const files = await fs.readdir(dir);
      for (const file of files) {
        if (!file.startsWith(prefix) || !file.endsWith(".components.html")) continue;
        if (file === `${oldId}.components.html`) continue;
        const suffix = file.slice(oldId.length);
        plans.push({
          from: path.join(dir, file),
          to: path.join(dir, `${newId}${suffix}`),
          kind: "companion",
        });
      }
    } catch {
      // dir missing is handled by primary plan absence
    }
  }
  // Phase I round 3+4 Must-fix F (Codex round 4 M-5): Puck screen は payload を
  // `screens/<screenId>/puck-data.json` (subdirectory) に持つ。旧実装はこれを rename plan に
  // 含めず、Puck screen を rename すると payload が old directory に残り新 id から不可視になる
  // (data corruption)。
  //
  // Phase J Must-fix D (#1298 round 5 Codex M-4): file 存在判定では一意に決まらない
  // (新規 Puck screen で puck-data.json が未生成の状態でも rename plan に含める必要があり、
  // また grapesjs screen に偶々 puck-data.json が残っているケースを誤検知しないため)、
  // resolveScreenEditorKind で project-default まで考慮して判定する。
  if (entityType === "screen") {
    let isPuck = false;
    try {
      const screenEntity = await readScreenEntity(oldId, root);
      if (isPlainObject(screenEntity)) {
        const ek = await resolveScreenEditorKind(
          (screenEntity as Record<string, unknown>).design,
          root,
        );
        isPuck = ek === "puck";
      }
    } catch {
      // best effort: 判定不能なら旧 fallback (file 存在ベース) に倒す
      isPuck = await fileExists(path.join(dir, oldId, "puck-data.json"));
    }
    if (isPuck) {
      const puckFrom = path.join(dir, oldId, "puck-data.json");
      if (await fileExists(puckFrom)) {
        plans.push({
          from: puckFrom,
          to: path.join(dir, newId, "puck-data.json"),
          kind: "companion",
        });
      }
    }
  }
  // 画面フロー・ER 図の配置を 1 つ 1 ファイルにした形 (#1831): 位置のファイル (ファイル名が id) も、主ファイルに随伴して名前を変える
  const layoutDef = entityType === "screen" ? SCREEN_FLOW_POSITIONS_DEF : entityType === "table" ? ER_LAYOUT_DEF : null;
  if (layoutDef && await isCollectionSplitAt(layoutDef, root)) {
    const from = collectionEntryFile(layoutDef, 0, dataRoot, oldId);
    if (await fileExists(from)) plans.push({ from, to: collectionEntryFile(layoutDef, 0, dataRoot, newId), kind: "companion" });
  }
  return plans;
}
