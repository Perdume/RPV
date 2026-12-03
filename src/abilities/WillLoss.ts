import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player, PlayerStatus } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

// 전의 상실 (디버프형) 2/2회
// 사용 조건: 대상 지정
// 패시브:
// 1. 3의 배수 턴 시작시마다, 전의 상실 상태이상을 가진 플레이어는 가하는 피해 1 감소 또는 받는 피해 1 증가를 얻습니다.
// 2. 짝수 턴 시작시마다, 자신의 사용 가능 횟수가 0이라면 1을 얻습니다.
// 효과: 대상에게 전의 상실을 가합니다.
export class WillLoss extends BaseAbility {
  constructor() {
    super('willLoss', '전의 상실', '대상에게 전의 상실을 가합니다.', 0, 2);
    this.priority = PRIORITY.NORMAL;
    this.activeWhileOwnerDead = true; // 이미 가한 전의 상실은 계속 효과를 냄
  }

  onTurnBegin(ctx: TurnContext, owner: Player): void {
    if (ctx.turn % 3 === 0) {
      for (const player of ctx.alive()) {
        if (!ctx.statusEffects.hasStatusEffect(player.id, 'will_loss')) continue;
        const effectId = ctx.random() < 0.5 ? 'damage_reduction' : 'damage_increase';
        ctx.applyStatus(null, player, effectId, 1);
        ctx.log(`[${this.name}] ${player.name}이(가) ${effectId === 'damage_reduction' ? '가하는 피해 1 감소' : '받는 피해 1 증가'}를 얻습니다.`);
      }
    }
    if (ctx.turn % 2 === 0 && owner.status !== PlayerStatus.DEAD && owner.abilityUses === 0) {
      ctx.gainUses(owner, 1, `${this.name} 패시브`);
    }
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    return this.requireOtherTarget(ctx, use);
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const target = ctx.byId(use.targets[0])!;
    if (!ctx.applyStatus(use.user, target, 'will_loss', 1, 'now', this.name)) {
      return `${this.name}: ${target.name}에게 영향을 주지 못했습니다.`;
    }
    return `${this.name}: ${target.name}에게 전의 상실을 가합니다.`;
  }
}
