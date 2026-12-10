// helpers/db.ts
//
// DB ヘルパー — Playwright E2E テスト用 Prisma seed / truncate
//
// PLACEHOLDER 解決表:
//   <DATABASE_URL>  : file:./dev.db  (diary アプリの SQLite パス。Prisma は schema.prisma のあるフォルダからの相対なので prisma/dev.db を指す)
//   Prisma model 名 : post, postTag, photo, tag, user
//   削除順          : postTag → photo → post → tag → user (FK 依存の逆順)
//
// 決まり (SCENARIO.md 9 章): 消すのは試験が作った行だけ。テーブル全体を消さない。seed-data の表の行は消さない・書き換えない。
// 注意: D-7 (SQLite --workers=1) に従い、このヘルパーは並列実行を想定しない。

import { PrismaClient } from '@prisma/client';

// global-setup.ts が試験用の DB を指す値にする。無いまま開発の DB につながないように止める
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL が未設定です (global-setup.ts を通して流す)');
const prisma = new PrismaClient();

/** 試験が作った行の id (model ごと) */
const createdIds = { post: [] as number[], tag: [] as number[], user: [] as number[] };
export function track(model: keyof typeof createdIds, id: number): void {
  createdIds[model].push(id);
}

export interface SeedUser {
  username: string;
  email: string;
  /** bcrypt ハッシュ化済みパスワードを渡すこと */
  passwordHash: string;
  role?: 'user' | 'admin';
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
    email: 'e2e-testuser@example.com',
    // PLACEHOLDER: bcrypt.hashSync('password', 10) の値を設定
    passwordHash: '$2b$10$PLACEHOLDER_HASH',
    role: 'user',
  },
  {
    username: 'e2e-admin',
    email: 'e2e-admin@example.com',
    // PLACEHOLDER: bcrypt.hashSync('diary-admin', 10) の値を設定
    passwordHash: '$2b$10$PLACEHOLDER_ADMIN_HASH',
    role: 'admin',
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
    const row = await prisma.user.upsert({
      where: { username: user.username },
      update: {},
      create: {
        username: user.username,
        email: user.email,
        password: user.passwordHash,  // PLACEHOLDER: フィールド名が "password" か "passwordHash" か確認
        role: user.role ?? 'user',
      },
    });
    track('user', row.id);
  }

  // posts の seed (指定された場合のみ)
  if (options.posts) {
    for (const post of options.posts) {
      // PLACEHOLDER: Post モデルのフィールド名を確認して調整
      const row = await prisma.post.create({
        data: {
          title: post.title,
          body: post.body,
          status: post.status ?? 'draft',
          author: {
            connect: { username: post.authorUsername },
          },
        },
      });
      track('post', row.id);
    }
  }
}

/**
 * テストデータの後片付け。afterAll で呼び出す
 *
 * 試験が作った行だけを、FK 依存の逆順 (child → parent) で消す。
 * アプリが作る子の行 (postTag・photo) は、親の post の id で消す。
 *
 * PLACEHOLDER: テーブル定義の FK 構造に合わせて削除順序を調整すること。
 */
export async function truncateTestData(): Promise<void> {
  const { post, tag, user } = createdIds;
  await prisma.postTag.deleteMany({ where: { postId: { in: post } } });
  await prisma.photo.deleteMany({ where: { postId: { in: post } } });
  await prisma.post.deleteMany({ where: { id: { in: post } } });
  await prisma.tag.deleteMany({ where: { id: { in: tag } } });
  await prisma.user.deleteMany({ where: { id: { in: user } } });
  post.length = 0;
  tag.length = 0;
  user.length = 0;
}

export { prisma };
