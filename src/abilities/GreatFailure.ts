import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

// 대실패 (디버프형) 1/1회
// 사용 조건: 대상 지정
// 패시브: 남은 사용 횟수가 0일 때, 누적 2턴을 행동하지 않는다면 사용 가능 횟수를 1 얻습니다.
// 효과: 대상의 능력 사용 유무에 따라 효과가 적용됩니다.
// - 능력 사용시: 해당 능력을 "모든 플레이어는 체력을 1 회복한다" 로서 대신 적용합니다.
// - 능력 미사용시: 대상의 이번 행동을 실패시킵니다.
export class GreatFailure extends BaseAbility {
  private idleTurns = 0;

  constructor() {
    super('greatFailure', '대실패', '대상의 능력을 "모든 플레이어 체력 1 회복"으로 바꾸거나, 대상의 행동을 실패시킵니다.', 0, 1);
    this.priority = PRIORITY.REPLACE_ABILITY;
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    return this.requireOtherTarget(ctx, use);
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    const target = ctx.byId(use.targets[0])!;
    const targetUse = ctx.useOf(target);

    if (targetUse && targetUse.state === 'pending') {
      if (!ctx.affect(user, target, this.name)) return `${this.name}: ${target.name}에게 영향을 주지 못했습니다.`;
      targetUse.state = 'replaced';
      ctx.log(`[${this.name}] ${target.name}의 ${targetUse.ability.name}이(가) "모든 플레이어는 체력을 1 회복한다"로 대신 적용됩니다.`);
      for (const player of ctx.alive()) {
        ctx.heal(player, 1, this.name);
      }
      return `${this.name}: ${target.name}의 능력을 대실패로 만듭니다.`;
    }

    ctx.failAction(user, target, this.name);
    return `${this.name}: ${target.name}의 행동을 실패시킵니다.`;
  }

  onTurnFinish(ctx: TurnContext, owner: Player): void {
    if (owner.abilityUses !== 0) return;
    if (!ctx.acted(owner)) this.idleTurns++;
    if (this.idleTurns >= 2) {
      this.idleTurns = 0;
      ctx.gainUses(owner, 1, `${this.name} 패시브`);
    }
  }
}
