import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

// 다중 타격 (공격형) 3/3회
// 사용 조건: 공격 행동
// 패시브: 게임 시작 후 5번째 턴 시작시 사용 가능 횟수를 1 얻습니다.
// 효과: 방어 / 회피를 사용하지 않은, 자신을 제외한 무작위 플레이어에게 추가로 공격을 행동합니다.
export class MultipleStrike extends BaseAbility {
  constructor() {
    super('multipleStrike', '다중 타격', '방어 / 회피를 사용하지 않은, 자신을 제외한 무작위 플레이어에게 추가로 공격을 행동합니다.', 0, 3);
    this.priority = PRIORITY.NORMAL;
  }

  onTurnBegin(ctx: TurnContext, owner: Player): void {
    if (ctx.turn === 5) {
      ctx.gainUses(owner, 1, this.name);
    }
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    return this.requireAction(ctx, use, 'ATTACK');
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const candidates = ctx.alive().filter(player => {
      const action = ctx.actionOf(player);
      return player !== use.user && action !== 'DEFEND' && action !== 'EVADE';
    });
    const target = ctx.pick(candidates);
    if (!target) {
      return `${this.name}: 추가로 공격할 대상이 없습니다.`;
    }
    ctx.addAttack(use.user, target, { label: this.name });
    return `${this.name}: ${target.name}에게 추가로 공격합니다.`;
  }
}
