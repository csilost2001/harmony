/**
 * next/link の代わり (試験と型検査用)。frontend は Next.js を持たないが、生成の見本 (ai-skills/generate-code/golden-examples) の部品が
 * next/link の Link を使うので、vitest の alias と tsconfig.test.json の paths でここへ向ける。
 * 本物と同じく <a> に href と残りの属性を渡す。本物を使っていることの印に data-next-link を付ける。
 */
import type { AnchorHTMLAttributes } from 'react';

export default function Link({ href, ...rest }: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & { href: string }) {
  return <a href={href} data-next-link="true" {...rest} />;
}
