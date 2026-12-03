import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, BasicActionType, PRIORITY } from '../engine/TurnContext';

// 예측 입력: 공격 / 방어 / 회피 / 미행동 / 능력 (예: "공격", "능력", "회피, 능력")
// - 공격 / 방어 / 회피 / 미행동 중 하나: 행동 예측 (미행동 = 패스를 고름, 무응답과 다름)
// - 능력: 능력 사용 예측
export function parsePrediction(input: string): { action?: BasicActionType; ability: boolean } {
  const text = input.toUpperCase();
  let action: BasicActionType | undefined;
  if (/공격|ATTACK/.test(text)) action = 'ATTACK';
  else if (/방어|DEFEND|DEF\b/.test(text)) action = 'DEFEND';
  else if (/회피|EVADE/.test(text)) action = 'EVADE';
  else if (/미행동|패스|PASS/.test(text)) action = 'PASS';
  return { action, ability: /능력|ABILITY/.test(text) };
}

const PREDICTION_LABEL: Record<BasicActionType, string> = { ATTACK: '공격', DEFEND: '방어', EVADE: '회피', PASS: '미행동' };

// 선제 예측 (디버프형) 2/2회
// 사용 조건: 자신 이외의 대상 지정
// 패시브: 연속 2턴 회피를 행동한다면 사용 가능 횟수를 1 얻습니다. (최대치 초과 불가)
// 효과: 대상의 공격 / 방어 / 회피 행동중 하나, 그리고 능력 사용 여부를 예측합니다.
// (입력: 공격 / 방어 / 회피 / 미행동 / 능력)
// - 행동 예측 성공시: 대상의 행동을 실패시키고, 다음 턴 해당 행동을 봉인합니다.
// - 능력 예측 성공시: 체력을 1 회복하고, 다음 턴 대상의 능력을 봉인합니다.
export class PreemptivePrediction extends BaseAbility {
  private evadeStreak = 0;

  constructor() {
    super('preemptivePrediction', '선제 예측', '대상의 행동과 능력 사용 여부를 예측합니다. 추가 입력: 공격 / 방어 / 회피 / 미행동 / 능력', 0, 2);
    this.priority = PRIORITY.FAIL_ACTION;
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    const targetError = this.requireOtherTarget(ctx, use);
    if (targetError) return targetError;
    const prediction = parsePrediction(use.input);
    return prediction.action || prediction.ability ? null : '예측을 입력해야 합니다. (공격 / 방어 / 회피 / 미행동 / 능력)';
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    const target = ctx.byId(use.targets[0])!;
    const prediction = parsePrediction(use.input);
    const results: string[] = [];

    if (prediction.action) {
      const intent = ctx.intentOf(target);
      // 미행동 예측은 패스를 고른 경우에만 맞음 (무응답은 미행동이 아님)
      const actual: BasicActionType | null = intent.responded ? intent.declaredAction : null;
      if (prediction.action === actual) {
        results.push(`행동 예측 성공 (${PREDICTION_LABEL[actual]})`);
        if (actual !== 'PASS' && ctx.failAction(user, target, this.name)) {
          ctx.sealNextTurn(user, target, actual, this.name);
        }
      } else {
        results.push('행동 예측 실패');
      }
    }

    if (prediction.ability) {
      if (ctx.usedAbility(target)) {
        results.push('능력 예측 성공');
        ctx.heal(user, 1, this.name);
        ctx.sealNextTurn(user, target, 'ABILITY', this.name);
      } else {
        results.push('능력 예측 실패');
      }
    }

    return `${this.name}: ${target.name} - ${results.join(', ')}`;
  }

  onTurnFinish(ctx: TurnContext, owner: Player): void {
    this.evadeStreak = ctx.actionOf(owner) === 'EVADE' ? this.evadeStreak + 1 : 0;
    if (this.evadeStreak >= 2) {
      this.evadeStreak = 0;
      ctx.gainUses(owner, 1, `${this.name} 패시브`);
    }
  }
}
