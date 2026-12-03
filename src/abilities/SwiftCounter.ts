import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

const MAX_REFUND_USES = 3;

// 날렵한 반격 (방어형) 2/2회
// 사용 조건: 없음
// 패시브: 능력을 사용한 턴, 자신을 공격한 플레이어가 없다면 사용 가능 횟수를 1회 돌려받습니다. (최대 3회)
// 효과: 이번 턴 이하의 효과를 전부 얻습니다.
// - 받는 피해가 1 감소합니다.
// - 회피 확률이 100%로 고정되며 회피 카운트가 증가하지 않습니다.
// - 자신을 공격한 플레이어가 1명이라면, 해당 플레이어에게 1의 피해를 가합니다.
// - 자신을 공격한 플레이어가 2명 이상이라면, 해당 플레이어들에게 균열을 부여하고 다음 턴 능력을 봉인합니다.
export class SwiftCounter extends BaseAbility {
  private activeTurn: number | null = null;

  constructor() {
    super('swiftCounter', '날렵한 반격', '받는 피해 감소, 회피 확률 100% 고정, 자신을 공격한 플레이어에게 반격합니다.', 0, 2);
    this.priority = PRIORITY.NORMAL;
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    this.activeTurn = ctx.turn;
    ctx.applyStatus(null, user, 'taken_damage_reduction', 1);
    const flags = ctx.flags(user);
    flags.evadeChance = 100;
    flags.noEvadeCountGain = true;
    return `${this.name}: 이번 턴 받는 피해가 1 감소하고 회피 확률이 100%로 고정됩니다.`;
  }

  onBeforeDamage(ctx: TurnContext, owner: Player): void {
    if (this.activeTurn !== ctx.turn) return;

    const attackers = ctx.attackersOf(owner).filter(attacker => attacker !== owner);
    if (attackers.length === 0) {
      ctx.gainUses(owner, 1, `${this.name} 패시브`, MAX_REFUND_USES);
    } else if (attackers.length === 1) {
      ctx.dealDamage(owner, attackers[0], 1, `${this.name} 반격`);
    } else {
      for (const attacker of attackers) {
        if (ctx.applyStatus(owner, attacker, 'crack', 1, 'now', `${this.name} 반격`)) {
          ctx.sealNextTurn(owner, attacker, 'ABILITY', `${this.name} 반격`);
        }
      }
    }
  }
}
