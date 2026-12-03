import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

// 억압된 자유 (디버프형) 2/2회
// 사용 조건: 없음
// 패시브: 누적 3턴을 행동하지 않으면 사용 가능 횟수를 1 얻습니다. (최대치 초과 불가)
// 효과: 방어 / 회피를 행동한 플레이어는 자신을 공격한 것으로 변경됩니다.
//       (n번이 방어 / 회피했다면 n번이 n번을 공격한 것으로 처리)
export class SuppressedFreedom extends BaseAbility {
  private idleTurns = 0;

  constructor() {
    super('suppressedFreedom', '억압된 자유', '방어 / 회피를 행동한 플레이어는 자기 자신을 공격한 것으로 변경됩니다.', 0, 2);
    this.priority = PRIORITY.REDIRECT;
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    const changed: string[] = [];
    for (const player of ctx.alive()) {
      if (player === user) continue;
      const action = ctx.actionOf(player);
      if (action !== 'DEFEND' && action !== 'EVADE') continue;
      if (ctx.makeSelfAttack(user, player, this.name)) {
        changed.push(player.name);
      }
    }
    return `${this.name}: ${changed.length > 0 ? `${changed.join(', ')}이(가) 자기 자신을 공격합니다.` : '변경된 행동이 없습니다.'}`;
  }

  onTurnFinish(ctx: TurnContext, owner: Player): void {
    if (ctx.acted(owner)) return;
    this.idleTurns++;
    if (this.idleTurns >= 3) {
      this.idleTurns = 0;
      ctx.gainUses(owner, 1, `${this.name} 패시브`);
    }
  }
}
