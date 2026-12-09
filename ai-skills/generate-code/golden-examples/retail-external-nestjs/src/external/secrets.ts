// 秘密情報 (@secret.<key>) を読む (生成物に 1 つ。#1631)。
// 写し方: ai-skills/generate-code/templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md の「鍵の読み方」
//
// @secret.<key> の環境の値の名前 <NAME> は、目録 secrets.<key> の name (source=env) を使う。目録に無いときだけ、
// key を大文字のスネークにした名前 (secretEnvName。例: runnerClientSecret → RUNNER_CLIENT_SECRET)。生成のときに名前を決めて readSecret に渡す。
//   1. <NAME>_FILE があれば、そのファイルの中身 (末尾の改行は取る)。docker の secrets (/run/secrets/…) と同じ作法
//   2. 無ければ <NAME> の値
// 両方あるときは <NAME>_FILE を優先し、警告を 1 度だけ出す (値は出さない)。どちらも無ければ undefined。
// 秘密情報はログに出さない。
import { readFileSync } from 'node:fs';

/** runnerClientSecret → RUNNER_CLIENT_SECRET */
export function secretEnvName(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toUpperCase();
}

const warned = new Set<string>();

/** name は環境の値の名前 (目録 secrets の name か、secretEnvName(key)) */
export function readSecret(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = (m) => console.warn(m),
  readFile: (path: string) => string = (p) => readFileSync(p, 'utf8'),
): string | undefined {
  const file = env[`${name}_FILE`];
  if (file) {
    if (env[name] !== undefined && !warned.has(name)) {
      warned.add(name);
      warn(`秘密情報 ${name} が、${name}_FILE と ${name} の両方で渡されています。${name}_FILE を使います`);
    }
    return readFile(file).replace(/\r?\n$/, '');
  }
  return env[name];
}
