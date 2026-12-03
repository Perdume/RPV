import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

// 다시 불타는 잿더미 (특수) 4/4회
// 사용 조건: - (패시브 전용)
// 패시브:
// 1. 턴 종료시 자신의 체력이 0이라면, 탈락을 저항하고 [1 + 남은 사용 횟수] 만큼 체력 회복합니다.
//    이때, 최대 체력도 제한됩니다 (회복량은 최대 체력을 넘지 않음). 남은 사용 횟수가 1 감소합니다.
// 2. 연속 2턴동안 다른 플레이어에게 피해를 받지 않았다면, 능력이 비활성화 됩니다.
export class RisingAshes extends BaseAbility {
  private turnsWithoutDamage = 0;

  constructor() {
    super('risingAshes', '다시 불타는 잿더미', '턴 종료시 체력이 0이라면 탈락을 저항하고 체력을 회복합니다.', 0, 4);
    this.priority = PRIORITY.NORMAL;
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    return { rejected: `${this.name}은(는) 패시브 능력이라 사용할 수 없습니다.` };
  }

  preventElimination(ctx: TurnContext, owner: Player): boolean {
    if (owner.abilityUses <= 0) return false;

    const amount = 1 + owner.abilityUses;
    owner.hp = Math.min(owner.maxHp, amount);
    owner.abilityUses--;
    ctx.log(`[${this.name}] ${owner.name}이(가) 탈락을 저항하고 체력을 ${owner.hp} 회복합니다. (남은 횟수 ${owner.abilityUses})`);
    return true;
  }

  onTurnFinish(ctx: TurnContext, owner: Player): void {
    this.turnsWithoutDamage = ctx.damageSourcesOf(owner).length > 0 ? 0 : this.turnsWithoutDamage + 1;
    if (this.turnsWithoutDamage >= 2) {
      this.isActive = false;
      ctx.log(`[${this.name}] ${owner.name}이(가) 연속 2턴동안 피해를 받지 않아 능력이 비활성화됩니다.`);
    }
  }
}
