import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player, PlayerStatus } from '../types/game.types';
import { TurnContext, AbilityUse, Attack, PRIORITY } from '../engine/TurnContext';

const MAX_DAMAGE_BONUS = 4;

// 잠식되는 고통의 기억 (공격형) 3/3회
// 사용 조건: 없음
// 패시브:
// 1. 연속 2턴째 공격 행동을 하지 않았다면, 매 턴 시작시 체력이 1 감소합니다.
// 2. 3번째 턴부터 적용됩니다. 이전 턴 감소한 체력 만큼 이번 턴 가하는 피해 증가를 얻습니다. (최대 4)
// 3. 턴 종료시 다른 플레이어가 탈락했다면, 체력을 [2 + 현재 탈락한 플레이어 수] 만큼 회복합니다. (게임당 1회)
// 효과: 이번 턴 0~4중 임의의 체력 감소 (체력 1 이하로 감소하지 않음), 공격 성공시 타겟에게 균열 부여,
// 다음 턴 가하는 피해 1 증가, 다음 턴 자신의 능력 봉인, 다음 턴 강조.
export class PainfulMemory extends BaseAbility {
  private turnsWithoutAttack = 0;
  private lastTurnHpLoss = 0;
  private recoveryUsed = false;
  private activeTurn: number | null = null;

  constructor() {
    super('painfulMemory', '잠식되는 고통의 기억', '이 고통을.. 나만 겪을 순 없잖아?', 0, 3);
    this.priority = PRIORITY.NORMAL;
  }

  onTurnBegin(ctx: TurnContext, owner: Player): void {
    if (this.turnsWithoutAttack >= 2) {
      ctx.loseHp(owner, 1, `${this.name} 패시브`);
    }
    if (ctx.turn >= 3 && this.lastTurnHpLoss > 0) {
      const bonus = Math.min(this.lastTurnHpLoss, MAX_DAMAGE_BONUS);
      ctx.applyStatus(null, owner, 'dealt_damage_increase', bonus);
      ctx.log(`[${this.name}] ${owner.name}이(가) 이전 턴 감소한 체력만큼 가하는 피해가 ${bonus} 증가합니다.`);
    }
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    this.activeTurn = ctx.turn;

    const roll = Math.floor(ctx.random() * 5); // 0~4
    const lost = ctx.loseHp(user, roll, this.name, 1);
    ctx.applyStatus(null, user, 'dealt_damage_increase', 1, 'next');
    ctx.sealNextTurn(null, user, 'ABILITY', this.name);
    ctx.emphasize(user, 'next');

    return `${this.name}: 체력이 ${lost} 감소하고, 이번 턴 공격 성공시 균열을 부여합니다.`;
  }

  onAttackResolved(ctx: TurnContext, owner: Player, attack: Attack): void {
    if (this.activeTurn === ctx.turn && attack.attacker === owner && attack.outcome === 'hit') {
      ctx.applyStatus(owner, attack.target, 'crack', 1, 'now', this.name);
    }
  }

  onTurnFinish(ctx: TurnContext, owner: Player): void {
    this.turnsWithoutAttack = ctx.actionOf(owner) === 'ATTACK' ? 0 : this.turnsWithoutAttack + 1;
    this.lastTurnHpLoss = ctx.damageTaken.get(owner) ?? 0;

    if (!this.recoveryUsed && ctx.eliminated.some(player => player !== owner)) {
      this.recoveryUsed = true;
      const eliminatedCount = ctx.players.filter(player => player !== owner && player.status === PlayerStatus.DEAD).length;
      ctx.heal(owner, 2 + eliminatedCount, `${this.name} 패시브`);
    }
  }
}
