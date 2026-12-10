/**
 * 状態遷移: CardState (card.state)。表と判定の見本 (retail の order-status.machine.ts と同じ形。ここは要る分だけ)。
 */
import { ConflictException } from '@nestjs/common';

export const CARD_STATES = ['Ready', 'Working', 'Reviewing', 'ReviewReady', 'Stopped', 'Done'] as const;
export type CardState = (typeof CARD_STATES)[number];

export interface CardStateTransition {
  from: CardState;
  to: CardState;
  trigger: string;
}

export const CARD_STATE_TRANSITIONS: readonly CardStateTransition[] = [
  { from: 'Ready', to: 'Working', trigger: '割り当てる' },
  { from: 'Working', to: 'Ready', trigger: 'やり直す' },
  { from: 'Working', to: 'Stopped', trigger: '止める' },
  { from: 'Working', to: 'Reviewing', trigger: 'レビューに出す' },
  { from: 'Reviewing', to: 'Ready', trigger: 'やり直す' },
  { from: 'Reviewing', to: 'Stopped', trigger: '止める' },
  { from: 'Reviewing', to: 'ReviewReady', trigger: 'レビューが終わる' },
  { from: 'ReviewReady', to: 'Done', trigger: '確かめて閉じる' },
  { from: 'Stopped', to: 'Ready', trigger: '再開する' },
];

export class InvalidCardStateTransitionError extends ConflictException {
  constructor(readonly from: string, readonly to: string) {
    super({
      code: 'INVALID_STATE_TRANSITION',
      stateMachine: 'CardState',
      from,
      to,
      message: `カードの状態を「${from}」から「${to}」には変えられません`,
    });
  }
}

export function assertCardStateTransition(from: string, to: string): CardStateTransition {
  const t = CARD_STATE_TRANSITIONS.find((x) => x.from === from && x.to === to);
  if (!t) throw new InvalidCardStateTransitionError(from, to);
  return t;
}
