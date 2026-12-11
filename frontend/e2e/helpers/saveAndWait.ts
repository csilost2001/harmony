/**
 * E2E 用: 編集中の画面で「保存」を押し (または Ctrl+S)、原本への保存が終わるまで待つ (#1627)。
 *
 * 以前の試験は、押したあと `expect(保存ボタン).not.toBeDisabled()` や `toBeDisabled()` で待っていた。
 * 前者は押した直後 (保存の要求がまだ始まっていない) に、後者は「保存中」のあいだにも成り立つので、
 * 実際には保存の完了を待たずに次へ進んでいた。単独で流すと保存が先に終わるので通るが、全件を並べて流すと
 * backend の応答が遅れ、保存の途中で画面を開き直して古い内容を読む・押せなくなった「保存」を待ち続けて
 * 時間切れになる、の形で落ちていた。
 *
 * 保存が終わった印は、ツールバーの状態の文「原本と同じ (hh:mm に保存)」。この文は、変更が無い (dirty が false)
 * ときだけ出る。dirty が false になるのは、`editSession.save` の応答を受けたあとの後処理 (`postSave` → `markClean`。
 * src/hooks/useResourceEditor.ts) だけで、押した直後や保存中には成り立たない。時刻は同じ応答で記録される
 * (src/mcp/mcpBridge.ts の `saveStatus.saved()`)。保存の前は「原本に未反映 …」なので、押す前の状態と取り違えない。
 * 保存が失敗した (応答がエラー) ときは dirty が残るので、この待ちは時間切れになる。
 *
 * 注意: テーブル・処理フローなど (業務フロー・帳票以外) は、backend が本体のファイルの書き込みに失敗しても
 * `ok: true` を返す (前からの振る舞い。editSessionService の save)。そのときもこの待ちは通るので、
 * 原本の中身を確かめたい試験は、ファイル (や開き直した画面) を読んで確かめる。
 */
import { expect, type Page } from "@playwright/test";

export interface SaveAndWaitOptions {
  timeout?: number;
  /** 保存ボタンを押す代わりに押すキー (例: "Control+s") */
  press?: string;
}

export async function saveAndWait(page: Page, opts: SaveAndWaitOptions = {}): Promise<void> {
  const timeout = opts.timeout ?? 15000;
  const status = page.getByTestId("edit-mode-save-status");
  // 押す前に、保存するものがある (状態の文が「原本に未反映」) ことを確かめる。無ければ、保存の印が押す前から出ている
  await expect(status).toContainText("原本に未反映", { timeout });
  if (opts.press) await page.keyboard.press(opts.press);
  else await page.getByTestId("edit-mode-save").click();
  await expect(status).toContainText(/原本と同じ \(\d{2}:\d{2} に保存\)/, { timeout });
  await expect(page.getByTestId("edit-mode-save")).toBeDisabled();
}
