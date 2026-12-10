// 生成: npm run export:runtime-context (#1648)。手で直さない (設計を直して作り直す)。
// @setting.* (設定) の読み先。設定の目録: テーブル settings の seed-data (SettingDefaults)
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** 設定のキー → 式の名前 (`@setting.<名前>`)。. で区切り、2 つ目からの先頭 1 字を大文字にしてつなぐ (式の仕様 §4.5。作り方はこれだけ) */
export function settingName(key: string): string {
  return key.split('.').filter(Boolean).map((p, i) => (i === 0 ? p : p.charAt(0).toUpperCase() + p.slice(1))).join('');
}

/** 設定の値の読み方: 文字なら JSON として読み、読めなければ文字のまま (式の仕様 §4.5) */
export function decodeSettingValue(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? null;
  try { return JSON.parse(value); } catch { return value; }
}

/** 式の名前 → 設定のキー (目録の 5 件) */
export const SETTING_KEYS: Readonly<Record<string, string>> = Object.freeze({
  retryMax: "retry.max",
  agentProposePerCard: "agent.propose.perCard",
  reviewMode: "review.mode",
  usageTemporaryOpenUntil: "usage.temporaryOpenUntil",
  noticeText: "notice.text",
});

/**
 * 設定 (式の名前 → 値)。型は目録の既定値から決める (null の既定は string | null)。
 * DB の値の型は確かめないので、値を書き換える口 (設定の保存) で型と範囲を確かめる
 */
export interface Settings {
  /** retry.max */
  retryMax: number;
  /** agent.propose.perCard */
  agentProposePerCard: number;
  /** review.mode */
  reviewMode: string;
  /** usage.temporaryOpenUntil */
  usageTemporaryOpenUntil: string | null;
  /** notice.text */
  noticeText: string;
  /** 目録に無いキー (同じ決まりで名前を作る) */
  [name: string]: unknown;
}

/** 目録の既定値 (式の名前 → 値)。DB に行が無いキーは、この値で読む (null で読まない) */
export const SETTING_DEFAULTS: Readonly<Settings> = Object.freeze({
  retryMax: 2,
  agentProposePerCard: 3,
  reviewMode: "human",
  usageTemporaryOpenUntil: null,
  noticeText: "そのままの文",
});

/** DB の行から、式の名前 → 値の表を作る。目録の既定値に、DB の値を重ねる (目録に無いキーも同じ決まりで名前を作る) */
export function settingsFromRows(rows: Array<{ key: string; value: unknown }>): Settings {
  const out: Settings = Object.assign(Object.create(null), SETTING_DEFAULTS);
  for (const r of rows) out[settingName(r.key)] = decodeSettingValue(r.value);
  return out;
}

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  /** いまの設定 (式の名前 → 値)。`@setting.*` を読むアクションの最初に 1 回読み、`setting.<名前>` で引く */
  async all(): Promise<Settings> {
    const rows = await this.prisma.setting.findMany({ select: { key: true, value: true } });
    return settingsFromRows(rows as Array<{ key: string; value: unknown }>);
  }
}
