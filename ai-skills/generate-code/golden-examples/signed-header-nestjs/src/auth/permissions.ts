// アクションの requiredPermissions を、見分けた相手 (Principal) に照らす (#1634)。生成物に 1 つ。
// 写し方: ai-skills/generate-code/templates/backend/typescript-nestjs/AUTH_SIGNED_HEADER.md
//
// - 人: 役 (app_role) を、規約の role.<役>.permissions (inherits を含めて) に展開して照らす。役の無い人は、権限なし
// - アプリ: 範囲 (scopes) に、権限のキー (@conv.permission.<key> の key) そのものが入っているかで照らす
// - 人の代わりにアプリが呼ぶ (act): 人の役と、アプリの範囲の両方を満たすときだけ (積)
// requiredPermissions が無い (空の) アクションは、印が確かめられれば誰でも通す。

import type { Principal } from './signed-header';

/** 規約の role (conventions.role) の形 */
export type RoleCatalog = Record<string, { permissions: string[]; inherits?: string[] }>;

/** 役 → その役が持つ権限 (inherits をたどる。輪になっていても止まる) */
export function expandRoles(roles: RoleCatalog): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const collect = (name: string, seen: Set<string>, acc: Set<string>) => {
    if (seen.has(name)) return;
    seen.add(name);
    const r = roles[name];
    if (!r) return;
    for (const p of r.permissions) acc.add(p);
    for (const parent of r.inherits ?? []) collect(parent, seen, acc);
  };
  for (const name of Object.keys(roles)) {
    const acc = new Set<string>();
    collect(name, new Set(), acc);
    out.set(name, acc);
  }
  return out;
}

export function isAllowed(p: Principal, required: readonly string[], rolePermissions: Map<string, Set<string>>): boolean {
  if (!required.length) return true;
  const byRole = () => {
    const perms = p.role ? rolePermissions.get(p.role) : undefined;
    return !!perms && required.every((r) => perms.has(r));
  };
  const byScopes = () => required.every((r) => p.scopes.includes(r));
  if (p.kind === 'app') return byScopes();
  if (p.via) return byRole() && byScopes();
  return byRole();
}
