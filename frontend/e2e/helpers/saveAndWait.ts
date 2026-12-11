/**
 * E2E 用: 編集中の画面で「保存」を押し、原本への保存が終わるまで待つ (#1627)。
 *
 * 以前の試験は、押したあと `expect(保存ボタン).not.toBeDisabled()` で待っていた。これは押した直後
 * (保存の要求がまだ始まっていない・ボタンがまだ「保存中」になっていない) にも成り立つので、
 * 実際には何も待たずに次へ進んでいた。単独で流すと保存が間に合うので通るが、全件を並べて流すと
 * backend の応答が遅れ、保存の途中で画面を開き直して古い内容を読む (table-edit)・保存のあとに
 * 押せなくなった「保存」を待ち続けて時間切れになる (history-share) 形で落ちていた。
 *
 * 保存が終わった印は、ツールバーの状態の文「原本と同じ (hh:mm に保存)」。これは backend が
 * `editSession.save` に応答した (= 原本を書いた) あとに、変更が無くなった状態でだけ出る
 * (src/store/saveStatus.ts・src/mcp/mcpBridge.ts)。保存の前は「原本に未反映 …」なので、押す前の状態と取り違えない。
 */
import { expect, type Page } from "@playwright/test";

export async function saveAndWait(page: Page, timeout = 15000): Promise<void> {
  const status = page.getByTestId("edit-mode-save-status");
  // 押す前に、保存するものがある (状態の文が「原本に未反映」) ことを確かめる。無ければ、保存の印が押す前から出ている
  await expect(status).toContainText("原本に未反映", { timeout });
  await page.getByTestId("edit-mode-save").click();
  await expect(status).toContainText(/原本と同じ \(\d{2}:\d{2} に保存\)/, { timeout });
  await expect(page.getByTestId("edit-mode-save")).toBeDisabled();
}
