/**
 * 欄の「?」: 設計データ (JSON) での欄の名前を、ポインタを合わせたときだけ出す (#1766)。
 * 見出しには日本語の名前だけを出し、英語の名前は出さない。要る人 (設計の JSON と見比べる人・AI に頼む人) は「?」で見る。
 * 例: 「表示名 <KeyName>label</KeyName>」。値そのもの (保存される文字) は変えない。
 *
 * 欄の名前の文字は、見えない形で残す (要確認の「直す」が欄の名前で欄を探すため。utils/issueJump.ts の labelIn)。
 */
import "../../styles/keyName.css";

export function KeyName({ children }: { children: string }) {
  // 読み上げでは、日本語の欄の名前だけを読む (label の中にあると、「名前name」のように続けて読まれる)
  return (
    <span className="hm-key-name" aria-hidden="true" data-key-name={children} title={`設計データの名前: ${children}`}>
      <i className="bi bi-question-circle" />
      <span className="visually-hidden">{children}</span>
    </span>
  );
}
