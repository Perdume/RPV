import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

// 소멸 (특수) 4/4회
// 사용 조건: 행동하지 않음
// 효과: 이번 턴 이하의 효과를 적용합니다.
// - 이번 턴 강조됩니다.
// - 모든 피해와 능력의 영향을 받지 않습니다.
// - 사용시 체력이 3 이하였다면 체력을 1 회복합니다.
// - 자신을 공격한 플레이어가 2명 이상이라면 체력을 1 회복합니다.
// - 자신을 공격한 플레이어가 3명 이상이라면 해당 플레이어들에게 1의 피해를 가합니다.
export class Annihilation extends BaseAbility {
  private activeTurn: number | null = null;

  constructor() {
    super('annihilation', '소멸', '이번 턴 모든 피해와 능력의 영향을 받지 않습니다.', 0, 4);
    this.priority = PRIORITY.IMMUNITY;
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    return ctx.acted(use.user) ? '행동하지 않아야 합니다.' : null;
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    this.activeTurn = ctx.turn;
    ctx.emphasize(user);
    const flags = ctx.flags(user);
    flags.damageImmune = true;
    flags.abilityImmune = true;
    if (user.hp <= 3) ctx.heal(user, 1, this.name);
    return `${this.name}: 이번 턴 모든 피해와 능력의 영향을 받지 않습니다.`;
  }

  onBeforeDamage(ctx: TurnContext, owner: Player): void {
    if (this.activeTurn !== ctx.turn) return;
    const attackers = ctx.attackersOf(owner).filter(attacker => attacker !== owner);
    if (attackers.length >= 2) ctx.heal(owner, 1, this.name);
    if (attackers.length >= 3) {
      for (const attacker of attackers) {
        ctx.dealDamage(owner, attacker, 1, this.name);
      }
    }
  }
}
