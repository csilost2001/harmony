/**
 * 設計の JSON のキー名を、日本語の欄の名前の後ろに小さく添える (設計の JSON と見比べられるように)。
 * 例: 「表示名 <KeyName>label</KeyName>」。値そのもの (保存される文字) は変えず、画面に出す名前だけを日本語にする。
 */
import "../../styles/keyName.css";

export function KeyName({ children }: { children: string }) {
  return <code className="hm-key-name">{children}</code>;
}
