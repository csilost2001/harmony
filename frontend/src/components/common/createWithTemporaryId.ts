/**
 * 作成の窓の「作る」: 作るときだけの保存で作り、同じ ID がサーバにすでにあれば (ほかの人が同じ仮の ID で先に作った)、
 * 窓が入れた仮の ID のままなら、サーバにある ID から次の番号を決めて作り直す (#1763)。利用者が打った ID なら、勝手に変えず、
 * EntityIdTakenError を投げる (窓は開いたまま、窓の中に理由を出し、打った内容を残す)。先の人の設計は上書きしない (サーバが断る)。
 */
import { DOC_EXISTS_MARK, ENTITY_EXISTS_MARK, isTemporaryId, nextTemporaryId, type TemporaryIdKind } from "@harmony/shared";

/** 利用者が打った ID が、作るときにはもう使われていた (窓の中に出す理由) */
export class EntityIdTakenError extends Error {
  readonly id: string;
  constructor(id: string) {
    super(`ID「${id}」は、ほかの人が先に作っています。別の ID を入れてください (入れた内容は残っています)`);
    this.name = "EntityIdTakenError";
    this.id = id;
  }
}

/** 作るときだけの保存が、同じ ID がすでにあるので断った失敗か (画面・テーブル・処理フローなどは [entity-exists]、業務フロー・帳票は [DOC_EXISTS]) */
export function isEntityExistsError(e: unknown): boolean {
  const text = String(e instanceof Error ? e.message : e);
  return text.includes(ENTITY_EXISTS_MARK) || text.includes(DOC_EXISTS_MARK);
}

export interface CreateWithTemporaryIdOptions<T> {
  /** 窓で決めた ID */
  id: string;
  /** 窓が入れた仮の ID のままか (EntityIdInput の isSystemTemporary)。true のときだけ、次の番号で作り直す */
  renumber: boolean;
  kind: TemporaryIdKind;
  /** サーバにある同じ種類の ID (作り直すときに読み直す) */
  existingIds: () => Promise<readonly string[]>;
  /** その ID で作る (作るときだけの保存。断られたら `[entity-exists]` の失敗を投げる) */
  create: (id: string) => Promise<T>;
  /** 作り直す回数の上限 (既定 5) */
  maxRetries?: number;
}

export async function createWithTemporaryId<T>(opts: CreateWithTemporaryIdOptions<T>): Promise<{ id: string; result: T }> {
  let id = opts.id;
  const tried: string[] = [];
  for (let attempt = 0; ; attempt++) {
    try {
      return { id, result: await opts.create(id) };
    } catch (e) {
      if (!isEntityExistsError(e)) throw e;
      if (!opts.renumber || !isTemporaryId(id)) throw new EntityIdTakenError(id);
      if (attempt >= (opts.maxRetries ?? 5)) throw new Error(`仮の ID で作れませんでした (ほかの人が続けて作っています)。少し待ってから、もう一度作ってください`);
      tried.push(id);
      id = nextTemporaryId(opts.kind, [...await opts.existingIds(), ...tried]);
    }
  }
}
