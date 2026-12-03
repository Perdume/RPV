import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

const JUDGE_HP = 5000;
const COINS_FOR_FIXED_DAMAGE = 3;
const FIXED_DAMAGE = 100;

// 심판자 (특수) 무제한
// 사용 조건: - (패시브 전용)
// 패시브:
// 1. 매 턴 행동하지 않은 플레이어에게 패스코인을 1 적용하며, 패스코인을 가진 모든 플레이어를 공격합니다.
//    행동하지 않은 플레이어 = 무응답 (입력이 없거나, 능력으로 행동하지 않은 것으로 기록됨).
//    패스를 고른 미행동은 대상이 아니다.
// 2. 패스코인은 이하의 효과를 갖습니다.
//    - 다른 능력의 영향을 받지 않습니다. / 행동을 한다면 즉시 제거됩니다.
//    - 수치가 3이 되면 받는 피해가 100으로 고정됩니다.
// 3. 자신의 최대 체력은 5000이 되며 매 턴 체력을 5000 회복합니다.
// 이 능력은 0번에 자동으로 배정됩니다.
export class Judge extends BaseAbility {
  constructor() {
    super('judge', '심판자', '행동하지 않은 플레이어에게 패스코인을 적용하고, 패스코인을 가진 플레이어를 공격합니다.', 0, 0);
    this.unlimited = true;
    this.autoAssignNumber = 0;
    this.priority = PRIORITY.NORMAL;
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    return { rejected: `${this.name}은(는) 패시브 능력이라 사용할 수 없습니다.` };
  }

  onTurnBegin(ctx: TurnContext, owner: Player): void {
    owner.maxHp = JUDGE_HP;
    owner.hp = JUDGE_HP;
  }

  onAbilitiesResolved(ctx: TurnContext, owner: Player): void {
    for (const player of ctx.alive()) {
      if (player === owner) continue;

      if (!ctx.isUnresponsive(player)) {
        ctx.statusEffects.removeStatusEffect(player.id, 'pass_coin');
        continue;
      }
      ctx.statusEffects.applyStatusEffect(player.id, 'pass_coin', -1, 1);
    }

    for (const player of ctx.alive()) {
      const coins = ctx.statusEffects.getStacks(player.id, 'pass_coin');
      if (player === owner || coins === 0) continue;
      if (coins >= COINS_FOR_FIXED_DAMAGE) {
        ctx.flags(player).fixedTakenDamage = FIXED_DAMAGE;
      }
      ctx.addAttack(owner, player, { label: `${this.name} (패스코인 ${coins})` });
    }
  }
}
