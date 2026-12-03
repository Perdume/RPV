import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

// HS.50 대물 저격소총 (공격형) 2/2회
// 사용 조건: 공격 행동
// 패시브: 게임 시작 후 5번째 턴 시작시, 사용 가능 횟수를 최대치로 재충전 합니다.
// 효과: 공격 타겟의 행동에 따라 효과가 적용됩니다.
// - 공격: 타겟이 공격하는 그 대상에게까지 1의 피해를 연쇄적으로 가합니다.
// - 방어 / 회피: 타겟에게 균열을 부여하고, 다음 턴 타겟의 능력을 봉인합니다.
// - 능력 사용: 타겟의 능력 사용이 전체 로그에 나타나며, 자신은 체력을 1 회복합니다.
export class SniperRifle extends BaseAbility {
  constructor() {
    super('sniperRifle', 'HS.50 대물 저격소총', '공격 타겟의 행동에 따라 효과가 적용됩니다.', 0, 2);
    this.priority = PRIORITY.NORMAL;
  }

  onTurnBegin(ctx: TurnContext, owner: Player): void {
    if (ctx.turn === 5) {
      this.refillUses(ctx, owner);
    }
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    return this.requireAction(ctx, use, 'ATTACK');
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    const target = ctx.byId(ctx.intentOf(user).targets[0]);
    if (!ctx.isAlive(target)) {
      return { rejected: '공격 타겟이 없습니다.' };
    }

    const targetIntent = ctx.intentOf(target);
    if (targetIntent.action === 'ATTACK') {
      for (const chainTargetId of targetIntent.targets) {
        const chainTarget = ctx.byId(chainTargetId);
        if (ctx.isAlive(chainTarget) && chainTarget !== user) {
          ctx.dealDamage(user, chainTarget, 1, `${this.name} 연쇄`);
        }
      }
    } else if (targetIntent.action === 'DEFEND' || targetIntent.action === 'EVADE') {
      if (ctx.applyStatus(user, target, 'crack', 1, 'now', this.name)) {
        ctx.sealNextTurn(user, target, 'ABILITY', this.name);
      }
    }

    if (ctx.usedAbility(target)) {
      ctx.revealAbility(target);
      ctx.heal(user, 1, this.name);
    }

    return `${this.name}: ${target.name}을(를) 저격합니다.`;
  }
}
