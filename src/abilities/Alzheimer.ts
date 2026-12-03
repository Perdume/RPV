import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player, StatusEffectId } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY, STATUS_HIDDEN_TURN_FLAG } from '../engine/TurnContext';

const RANDOM_DEBUFFS: StatusEffectId[] = ['damage_reduction', 'crack', 'damage_increase', 'ability_seal'];

// 알츠하이머 (디버프형) 1/2회
// 사용 조건: 대상 지정
// 패시브: 자신이 피해를 누적 2 받을 때마다 사용 가능 횟수를 1회 얻습니다. (최대치 초과 불가)
// 효과: 대상에게 이하의 효과를 전부 적용합니다.
// - 이번 턴 전체 로그에 행동하지 않은 것으로 기록됩니다.
// - 다음 턴 가하는 피해 1 감소, 균열 1, 받는 피해 1 증가, 능력 봉인 중 무작위로 두 종류의 상태이상을 받습니다.
// - 다음 턴 자신의 상태를 확인할 수 없습니다. (능력이 봉인된 경우에는 해당 상태이상만 고지합니다.)
export class Alzheimer extends BaseAbility {
  private damageCounter = 0;

  constructor() {
    super('alzheimer', '알츠하이머', '대상의 행동을 로그에서 지우고, 다음 턴 무작위 상태이상 두 개를 부여합니다.', 0, 2);
    this.startUses = 1;
    this.priority = PRIORITY.CHANGE_ACTION;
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

    ctx.hideAction(target);
    const pool = [...RANDOM_DEBUFFS];
    const chosen: StatusEffectId[] = [];
    while (chosen.length < 2 && pool.length > 0) {
      chosen.push(pool.splice(Math.floor(ctx.random() * pool.length), 1)[0]);
    }
    for (const effectId of chosen) {
      ctx.applyStatus(user, target, effectId, 1, 'next', this.name);
    }

    // 다음 턴 상태 확인 불가 (능력 봉인을 받았다면 그것만 고지)
    target.customFlags?.set(STATUS_HIDDEN_TURN_FLAG, {
      turn: ctx.turn + 1,
      onlyAbilitySeal: chosen.includes('ability_seal')
    });

    return `${this.name}: ${target.name}의 기억을 지웁니다.`;
  }

  onTurnFinish(ctx: TurnContext, owner: Player): void {
    this.damageCounter += ctx.damageTaken.get(owner) ?? 0;
    while (this.damageCounter >= 2) {
      this.damageCounter -= 2;
      ctx.gainUses(owner, 1, `${this.name} 패시브`);
    }
  }
}
