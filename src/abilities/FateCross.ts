import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY, FATE_CROSS_TURN_FLAG } from '../engine/TurnContext';

// 운명 교차 (특수) 무제한
// 사용 조건: 대상 지정
// 효과: 즉시 대상 플레이어와 번호가 교체되며, 행동은 변화시키지 않습니다.
// 초반 보호 선택지 1을 고른 플레이어는 다음 턴에 한해 자신의 능력과 별개로 사용할 수 있습니다.
export class FateCross extends BaseAbility {
  constructor() {
    super('fateCross', '운명 교차', '즉시 대상 플레이어와 번호가 교체되며, 행동은 변화시키지 않습니다.', 0, 0);
    this.unlimited = true;
    this.priority = PRIORITY.NUMBER_SWAP; // 다른 모든 처리보다 먼저 번호를 교체
  }

  isGrantedTemporarily(ctx: TurnContext, player: Player): boolean {
    return player.customFlags?.get(FATE_CROSS_TURN_FLAG) === ctx.turn;
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    return this.requireOtherTarget(ctx, use);
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    const target = ctx.byId(use.targets[0])!;
    if (!ctx.affect(user, target, this.name)) {
      return `${this.name}: ${target.name}에게 영향을 주지 못했습니다.`;
    }
    if (use.free) user.customFlags?.delete(FATE_CROSS_TURN_FLAG);

    const userNumber = user.id;
    const targetNumber = target.id;
    ctx.swapNumbers(user, target);
    ctx.log(`[${this.name}] ${user.name}과(와) ${target.name}의 번호가 교체되었습니다. (${userNumber} ↔ ${targetNumber})`);
    return `${this.name}: 번호를 교체했습니다.`;
  }
}
