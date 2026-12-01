/**
 * 設計の JSON のキー名を、日本語の欄の名前の後ろに小さく添える (設計の JSON と見比べられるように)。
 * 例: 「表示名 <KeyName>label</KeyName>」。値そのもの (保存される文字) は変えず、画面に出す名前だけを日本語にする。
 */
import "../../styles/keyName.css";

export function KeyName({ children }: { children: string }) {
  // 読み上げでは、日本語の欄の名前だけを読む (label の中にあると、「名前name」のように続けて読まれる)。キーは、ポインタを合わせると出る
  return <code className="hm-key-name" aria-hidden="true" title={`設計の JSON でのキー: ${children}`}>{children}</code>;
}
