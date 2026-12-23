/**
 * commonProcess (共通処理の呼び出し) と取引の決まりの点検 (#1686。仕様: docs/spec/process-flow-transaction.md §2.2)。
 *
 * - error: `transaction: "mandatory"` (取引の中でだけ呼ばれる処理) の共通処理を、取引の外から呼んでいる
 * - warning: 取引 (transactionScope の steps) の中で呼ぶ共通処理が、外部システムを呼ぶ (DB の取引に外部の呼び出しは巻き込めない。取引が長くなる・外へ出た結果は戻らない)
 *
 * 「取引の中」とは、呼ぶ工程が transactionScope の steps の中にあるか、呼び元のアクション自身が mandatory のとき。
 * transactionScope の onCommit・onRollback の中は、取引の外 (commit・rollback のあとに走る)。
 * 純粋関数で、書き込まない。
 */
import type { DesignDocInput, DocFlow, DocIssue } from "../designDocument.js";
import type { FlowStep } from "../flowStructure.js";
import { stepChildLists } from "../flowWords.js";
import { FlowPlace, both, issueText, withText } from "./issueText.js";

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

/** 工程を入れ子ごと歩く。inTx は、その工程が取引の中で動くか。visit が false を返すと、その工程の子へは入らない */
function walk(steps: readonly FlowStep[] | undefined, inTx: boolean, base: boolean, visit: (s: Rec, inTx: boolean) => void): void {
  for (const s of steps ?? []) {
    if (!isRecord(s)) continue;
    visit(s, inTx);
    for (const g of stepChildLists(s)) {
      // transactionScope: steps は取引の中。onCommit・onRollback は取引の外 (呼び元のアクション自身が mandatory なら、その取引の中のまま)
      const childTx = s.kind === "transactionScope" ? (g.role === "steps" ? true : g.role === "onCommit" || g.role === "onRollback" ? base : inTx) : inTx;
      walk(g.steps, childTx, base, visit);
    }
  }
}

const isMandatoryFlow = (f: DocFlow): boolean => {
  const acts = (f.actions ?? []).filter(isRecord);
  // 呼ぶアクションは commonProcess からは決まらないので、すべてのアクションが mandatory のときだけ数える (一部だけなら、どれを呼ぶか決められない)
  return acts.length > 0 && acts.every((a) => a.transaction === "mandatory");
};

interface ExternalHit { flow: DocFlow; stepId: string }

/** 呼ぶ先の処理フロー (さらに呼ぶ先も) にある、取引の中で動く外部システムの工程。onCommit・onRollback の中と、応答を待たない (fireAndForget) ものは除く */
function externalsIn(flow: DocFlow, byId: Map<string, DocFlow>, seen: Set<string>): ExternalHit[] {
  if (seen.has(flow.meta.id)) return [];
  seen.add(flow.meta.id);
  const hits: ExternalHit[] = [];
  for (const a of (flow.actions ?? []).filter(isRecord)) {
    // 呼ぶ先の工程は、呼び元の取引の中で動く。その中の transactionScope の onCommit・onRollback は、外
    walk(a.steps as FlowStep[] | undefined, true, false, (s, inTx) => {
      if (!inTx) return;
      if (s.kind === "externalSystem" && s.fireAndForget !== true) hits.push({ flow, stepId: String(s.id ?? "?") });
      if (s.kind === "commonProcess" && typeof s.refId === "string") {
        const next = byId.get(s.refId);
        if (next) hits.push(...externalsIn(next, byId, seen));
      }
    });
  }
  return hits;
}

export function checkTransactionRules(input: DesignDocInput): DocIssue[] {
  const out: DocIssue[] = [];
  const byId = new Map(input.flows.map((f) => [f.meta.id, f] as const));
  for (const f of input.flows) {
    const sec = `処理フロー ${f.meta.name ?? f.meta.id}`;
    const ref = { kind: "processFlow" as const, id: f.meta.id };
    const place = new FlowPlace((f.actions ?? []).filter(isRecord));
    for (const a of (f.actions ?? []).filter(isRecord)) {
      const mandatory = a.transaction === "mandatory";
      walk(a.steps as FlowStep[] | undefined, mandatory, mandatory, (s, inTx) => {
        if (s.kind !== "commonProcess" || typeof s.refId !== "string") return;
        const callee = byId.get(s.refId);
        if (!callee) return; // 呼び先がなければ、参照の検査 (refId) が指摘する
        const at = place.step(a, s as Record<string, unknown>);
        const calleeName = callee.meta.name ?? callee.meta.id;
        if (!inTx && isMandatoryFlow(callee)) {
          out.push(withText({ severity: "error" as const, section: sec, ref }, issueText`${at}: 取引の中でだけ呼べる処理フロー「${calleeName}」${both(`(transaction: "mandatory") `, "")}を、取引の外から呼んでいます。${both(`呼ぶ工程を transactionScope の steps の中に入れるか、呼び元のアクションも transaction: "mandatory" にしてください`, "呼ぶ工程を取引の囲みの中に入れるか、呼び元の処理も「取引の中でだけ呼べる」にしてください", { field: "transaction" })}`));
        }
        if (inTx) {
          for (const h of externalsIn(callee, byId, new Set([f.meta.id]))) {
            const hs = (h.flow.actions ?? []).flatMap((ha) => { const st = findStep(ha.steps as FlowStep[] | undefined, h.stepId); return st ? [new FlowPlace(h.flow.actions ?? []).step(ha, st).human] : []; })[0];
            out.push(withText({ severity: "warning" as const, section: sec, ref }, issueText`${at}: 取引の中で呼ぶ処理フロー「${calleeName}」が、外部システムを呼んでいます (処理フロー「${h.flow.meta.name ?? h.flow.meta.id}」の${both(`工程 ${h.stepId}`, hs ?? "工程", { ids: { calleeStepId: h.stepId } })})。外部の呼び出しは DB の取引に巻き込めません。取引の外 ${both("(onCommit の中・応答を待たない fireAndForget)", "(確定のあと・応答を待たない呼び出し)")} に出してください`));
          }
        }
      });
    }
  }
  return out;
}

/** 入れ子ごと、ID で工程を探す (人向けの文で、呼び先の工程を番号と説明で書くため) */
function findStep(steps: readonly FlowStep[] | undefined, id: string): Record<string, unknown> | undefined {
  for (const st of steps ?? []) {
    if (!isRecord(st)) continue;
    if (st.id === id) return st;
    for (const g of stepChildLists(st)) { const hit = findStep(g.steps, id); if (hit) return hit; }
  }
  return undefined;
}
