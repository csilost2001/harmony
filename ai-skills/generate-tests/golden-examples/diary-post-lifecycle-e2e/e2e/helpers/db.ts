// helpers/db.ts
//
// DB ヘルパー — Playwright E2E テスト用 Prisma seed / truncate
//
// PLACEHOLDER 解決表:
//   DATABASE_URL    : global-setup.ts が試験用の DB (.tmp/e2e/test.db) を指す値にする
//   Prisma model 名 : post, postTag, photo, tag, user (列名はテーブル定義の物理名)
//   削除順          : postTag → photo → post → tag → user (子 → 親)
//
// 決まり (SCENARIO.md 9 章): 消すのは試験が作った行だけ。テーブル全体を消さない。seed-data の表の行は消さない・書き換えない。
// 注意: D-7 (SQLite --workers=1) に従い、このヘルパーは並列実行を想定しない。

import { PrismaClient } from '@prisma/client';

// 最初に使うときに作る (読み込んだだけでは確かめない。`playwright test --list` や試験の一覧は globalSetup を通らないため)
let client: PrismaClient | undefined;
function db(): PrismaClient {
  // 無いまま開発の DB につながないように止める
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL が未設定です (global-setup.ts を通して流す)');
  return (client ??= new PrismaClient());
}

/** 試験が作った行の id (model ごと) */
const createdIds = { post: [] as number[], tag: [] as number[], user: [] as number[] };
export function track(model: keyof typeof createdIds, id: number): void {
  createdIds[model].push(id);
}

export interface SeedUser {
  username: string;
  displayName?: string;
  /** ハッシュ化済みパスワードを渡すこと */
  passwordHash: string;
}

export interface SeedPost {
  title: string;
  body: string;
  status?: 'draft' | 'published';
  authorUsername: string;
}

export interface SeedOptions {
  users?: SeedUser[];
  posts?: SeedPost[];
}

const DEFAULT_USERS: SeedUser[] = [
  {
    username: 'e2e-testuser',
    // 'password' の bcrypt ハッシュ。PLACEHOLDER: アプリのハッシュ方式が違えば、その方式で作り直す
    passwordHash: '$2b$10$oqxRcj2vdNRmUj7YMAo0BuWyXrjsmolw.Yb38QanCXB3zKsx/hM1G',
  },
];

/**
 * テストデータ seed
 * beforeEach / beforeAll で呼び出す
 *
 * PLACEHOLDER: diary アプリの Prisma スキーマに合わせた upsert ロジックに変更すること。
 */
export async function seedTestData(options: SeedOptions = {}): Promise<void> {
  const users = options.users ?? DEFAULT_USERS;

  for (const user of users) {
    // PLACEHOLDER: User モデルのフィールド名を確認して調整
    const row = await db().user.upsert({
      where: { username: user.username },
      update: {},
      create: {
        username: user.username,
        display_name: user.displayName,
        password_hash: user.passwordHash,
      },
    });
    track('user', row.id);
  }

  // posts の seed (指定された場合のみ)
  if (options.posts) {
    for (const post of options.posts) {
      // posts には外部キーの制約が無い (Post の model に user の関係は作られない) ので、user_id に id を直接入れる
      const author = await db().user.findUniqueOrThrow({ where: { username: post.authorUsername } });
      const row = await db().post.create({
        data: {
          user_id: author.id,
          title: post.title,
          body: post.body,
          status: post.status ?? 'draft',
        },
      });
      track('post', row.id);
    }
  }
}

/**
 * テストデータの後片付け。afterAll で呼び出す
 *
 * 試験が作った行だけを、子の行から親の順 (child → parent) で消す。
 * アプリが作る子の行 (postTag・photo) は、親の post の id で消す。
 *
 * PLACEHOLDER: テーブル定義の親子に合わせて削除順序を調整すること。
 */
export async function truncateTestData(): Promise<void> {
  const { post, tag, user } = createdIds;
  await db().postTag.deleteMany({ where: { post_id: { in: post } } });
  await db().photo.deleteMany({ where: { post_id: { in: post } } });
  await db().post.deleteMany({ where: { id: { in: post } } });
  await db().tag.deleteMany({ where: { id: { in: tag } } });
  await db().user.deleteMany({ where: { id: { in: user } } });
  post.length = 0;
  tag.length = 0;
  user.length = 0;
}

export { db };
