import "./UnreadableMark.css";

/**
 * 一覧の行の「読めないファイル」の印 (#1829)。設計の一覧を各設計のファイルから作る形で、設計のファイルが読めない (JSON でない・
 * オブジェクトでない) とき、backend は id を名前にして `unreadable: true` を付けて一覧に出す。ほかの設計は止めずに使える
 */
export function UnreadableMark({ item }: { item: unknown }) {
  if (!item || typeof item !== "object" || (item as { unreadable?: unknown }).unreadable !== true) return null;
  return (
    <span className="unreadable-file-mark" role="status" title="この設計のファイルが読めません (JSON の誤りなど)。名前の代わりに ID を出しています。設計の分析の「要確認」で場所を確かめ、ファイルを直してください">
      <i className="bi bi-exclamation-octagon" aria-hidden="true" /> 読めないファイル
    </span>
  );
}
