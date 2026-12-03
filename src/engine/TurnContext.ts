import { Player, PlayerStatus, StatusEffectId } from '../types/game.types';
import type { StatusEffectManager } from '../utils/StatusEffectManager';
import type { BaseAbility } from '../abilities/BaseAbility';

// 한 턴의 처리 상태. 엔진(TurnProcessor)이 만들고, 각 능력은 이 객체를 통해서만 게임에 영향을 준다.
// 능력별 규칙은 능력 클래스 안에 두고, 여기에는 여러 능력이 공유하는 규칙(행동 실패, 봉인, 강조,
// 능력 면역, 피해 합산 등)만 둔다.

export type BasicActionType = 'ATTACK' | 'DEFEND' | 'EVADE' | 'PASS';
export type SealableAction = 'ATTACK' | 'DEFEND' | 'EVADE';

export const SEAL_EFFECT: Record<SealableAction, StatusEffectId> = {
  ATTACK: 'attack_seal',
  DEFEND: 'defend_seal',
  EVADE: 'evade_seal'
};

export const ACTION_LABEL: Record<BasicActionType, string> = {
  ATTACK: '공격',
  DEFEND: '방어',
  EVADE: '회피',
  PASS: '패스'
};

// 능력 발동 순서 (높을수록 먼저). 면역 → 능력 대체 → 행동 실패 → 행동 변경 → 타겟 변경 → 일반
export const PRIORITY = {
  NUMBER_SWAP: 1000,
  IMMUNITY: 900,
  REPLACE_ABILITY: 800,
  FAIL_ACTION: 750,
  CHANGE_ACTION: 700,
  REDIRECT: 660,
  SHIFT_TARGET: 650,
  NORMAL: 500
} as const;

// 탈락 상태에서도 능력을 쓸 수 있는 플레이어 표시 (죽은 척 등)
export const CAN_USE_ABILITY_WHILE_DEAD_FLAG = 'canUseAbilityWhileDead';
// 다음 턴 자신의 상태를 확인할 수 없음 (알츠하이머)
export const STATUS_HIDDEN_TURN_FLAG = 'statusHiddenTurn';
// 초반 보호로 운명 교차를 쓸 수 있는 턴 (번호가 교체되어도 플레이어를 따라감)
export const FATE_CROSS_TURN_FLAG = 'fateCrossTurn';

// 플레이어의 이번 턴 기본 행동
export interface Intent {
  player: Player;
  declaredAction: BasicActionType; // 입력한 행동 (선제 예측 판정 기준)
  declaredTargets: number[];
  action: BasicActionType;         // 능력으로 바뀐 최종 행동
  targets: number[];               // 공격 타겟 번호 (첫 번째가 전체 로그상 타겟)
  failed: boolean;                 // 행동 실패 (Failed!)
  responded: boolean;              // 이번 턴 입력이 있었는지 (false = 무응답, 패스를 고른 미행동과 구분)
  selfAttack?: boolean;            // 능력으로 자기 자신을 공격하게 됨 (억압된 자유)
}

// 이번 턴 능력 사용
export interface AbilityUse {
  user: Player;
  ability: BaseAbility;
  targets: number[];    // 지정한 대상 번호 (추가 입력의 숫자 포함)
  input: string;        // 추가 입력 (<?>)
  free: boolean;        // 사용 횟수를 소모하지 않음 (초반 보호로 얻은 운명 교차 등)
  state: 'pending' | 'activated' | 'rejected' | 'replaced';
}

export interface AttackOptions {
  extra?: boolean;               // 능력으로 추가된 공격 (기본 행동 아님)
  label?: string;
  pierce?: boolean;              // 방어 / 회피 / 받는 피해 감소 무시
  ignoreEvade?: boolean;
  ignoreDealtReduction?: boolean;
  fixedDamage?: number;
}

export type AttackOutcome = 'pending' | 'hit' | 'defended' | 'evaded' | 'cancelled';

export interface Attack {
  attacker: Player;
  target: Player;
  damage: number;
  extra: boolean;
  label?: string;
  pierce: boolean;
  ignoreEvade: boolean;
  ignoreDealtReduction: boolean;
  fixedDamage?: number;
  outcome: AttackOutcome;
}

// 이번 턴에만 유효한 플레이어 상태
export interface TurnFlags {
  abilityImmune: boolean;        // 다른 플레이어의 능력 영향을 받지 않음
  hpAbilityImmune: boolean;      // 체력을 변동시키는 능력의 영향을 받지 않음 (원귀)
  damageImmune: boolean;         // 모든 피해를 받지 않음
  actionUnaffected: boolean;     // 기본 행동이 다른 능력의 영향을 받지 않음
  targetLocked: boolean;         // 공격 타겟이 변경되지 않음
  pierce: boolean;               // 자신의 공격이 방어 / 회피 / 받는 피해 감소를 무시
  ignoreDealtReduction: boolean; // 가하는 피해 감소의 영향을 받지 않음
  ignoreEvadeBelow100: boolean;  // 타겟의 회피 확률이 100% 미만이면 회피를 무시
  evadeChance?: number;          // 회피 확률 고정
  noEvadeCountGain: boolean;     // 회피 카운트가 증가하지 않음
  valueMultiplier: number;       // 행동의 모든 값 배수 (혼선)
  hidden: boolean;               // 전체 로그에 행동하지 않은 것으로 기록
  revealed: boolean;             // 능력 사용이 전체 로그에 나타남
  fixedTakenDamage?: number;     // 피해를 받으면 이 값으로 고정 (패스코인 3)
}

interface DamageEntry {
  source: Player | null;
  amount: number;
  pierce: boolean;
  label: string;
}

interface PendingHeal {
  target: Player;
  amount: number;
  label: string;
  fromAbility: boolean;
}

export interface TurnContextOptions {
  turn: number;
  players: Player[];
  logs: string[];
  statusEffects: StatusEffectManager;
  isExtreme: boolean;
  random: () => number;
  abilityOf: (player: Player) => BaseAbility | undefined;
  swapNumbers: (a: Player, b: Player) => void;
  baseEvadeChance: (player: Player) => number;
}

export class TurnContext {
  readonly turn: number;
  readonly players: Player[];
  readonly logs: string[];
  readonly statusEffects: StatusEffectManager;
  readonly isExtreme: boolean;
  readonly random: () => number;

  readonly intents = new Map<Player, Intent>();
  readonly uses: AbilityUse[] = [];
  readonly attacks: Attack[] = [];
  readonly eliminated: Player[] = [];      // 이번 턴 탈락한 플레이어
  readonly startHp = new Map<Player, number>();
  readonly damageTaken = new Map<Player, number>(); // 이번 턴 실제로 받은 피해 (체력 감소량)
  readonly statusDamage: Array<{ player: Player; amount: number; source: string }> = []; // 균열 등 상태이상 피해

  private readonly flagMap = new Map<Player, TurnFlags>();
  private readonly damage = new Map<Player, DamageEntry[]>();
  private readonly heals: PendingHeal[] = [];
  private readonly affectedBy = new Map<Player, Player[]>();
  private readonly damageLinks: Array<[Player, Player]> = [];
  private healsFlushed = false;
  private emphasizedSnapshot: Set<Player> | null = null;
  private readonly options: TurnContextOptions;

  constructor(options: TurnContextOptions) {
    this.options = options;
    this.turn = options.turn;
    this.players = options.players;
    this.logs = options.logs;
    this.statusEffects = options.statusEffects;
    this.isExtreme = options.isExtreme;
    this.random = options.random;
    for (const player of options.players) {
      this.startHp.set(player, player.hp);
    }
  }

  // === 조회 ===

  log(message: string): void {
    this.logs.push(message);
  }

  byId(id: number | undefined): Player | undefined {
    return id === undefined ? undefined : this.players.find(p => p.id === id);
  }

  isAlive(player: Player | undefined): player is Player {
    return !!player && player.status !== PlayerStatus.DEAD;
  }

  alive(): Player[] {
    return this.players.filter(p => p.status !== PlayerStatus.DEAD);
  }

  abilityOf(player: Player): BaseAbility | undefined {
    return this.options.abilityOf(player);
  }

  intentOf(player: Player): Intent {
    let intent = this.intents.get(player);
    if (!intent) {
      intent = { player, declaredAction: 'PASS', declaredTargets: [], action: 'PASS', targets: [], failed: false, responded: false };
      this.intents.set(player, intent);
    }
    return intent;
  }

  // 실제로 수행되는 행동 (실패한 행동은 PASS가 아니지만 효과가 없음)
  actionOf(player: Player): BasicActionType {
    return this.intentOf(player).action;
  }

  // 행동을 했는지 (패스가 아님)
  // "행동하지 않음"의 두 종류
  // - 미행동: 패스를 고름 / 무응답: 입력 자체가 없음
  // 조건식("행동하지 않았다면" 등)은 둘 다 포함 → acted()
  // 능력 효과로 "행동하지 않은 것으로 기록"되면 무응답으로 처리 → isUnresponsive()

  // 무응답: 입력이 없었거나, 능력으로 행동하지 않은 것으로 기록됨 (심판자 패스코인 대상)
  isUnresponsive(player: Player): boolean {
    return !this.intentOf(player).responded || this.flags(player).hidden;
  }

  // 행동했는지 (미행동·무응답 모두 false)
  acted(player: Player): boolean {
    return this.intentOf(player).action !== 'PASS';
  }

  flags(player: Player): TurnFlags {
    let flags = this.flagMap.get(player);
    if (!flags) {
      flags = {
        abilityImmune: false,
        hpAbilityImmune: false,
        damageImmune: false,
        actionUnaffected: false,
        targetLocked: false,
        pierce: false,
        ignoreDealtReduction: false,
        ignoreEvadeBelow100: false,
        noEvadeCountGain: false,
        valueMultiplier: 1,
        hidden: false,
        revealed: false
      };
      this.flagMap.set(player, flags);
    }
    return flags;
  }

  useOf(player: Player): AbilityUse | undefined {
    return this.uses.find(use => use.user === player && use.state !== 'rejected');
  }

  // 이번 턴 능력을 사용했는지 (대실패로 대체된 경우도 사용한 것으로 봄)
  usedAbility(player: Player): boolean {
    return this.uses.some(use => use.user === player && (use.state === 'activated' || use.state === 'pending' || use.state === 'replaced'));
  }

  // 대상을 공격한 플레이어 (취소된 공격 제외, 결과와 무관)
  attackersOf(target: Player): Player[] {
    const attackers = new Set<Player>();
    for (const attack of this.attacks) {
      if (attack.target === target && attack.outcome !== 'cancelled') attackers.add(attack.attacker);
    }
    return [...attackers];
  }

  // 이번 턴 피해를 준 다른 플레이어
  damageSourcesOf(target: Player): Player[] {
    const sources = new Set<Player>();
    for (const entry of this.damage.get(target) ?? []) {
      if (entry.source && entry.source !== target && entry.amount > 0) sources.add(entry.source);
    }
    return [...sources];
  }

  // 이번 턴 자신에게 영향을 준 능력 사용자
  abilitySourcesOf(target: Player): Player[] {
    return [...new Set(this.affectedBy.get(target) ?? [])];
  }

  evadeChanceOf(player: Player): number {
    const flags = this.flags(player);
    if (flags.evadeChance !== undefined) return flags.evadeChance;
    return Math.min(100, this.options.baseEvadeChance(player) * flags.valueMultiplier);
  }

  pick<T>(items: T[]): T | undefined {
    if (items.length === 0) return undefined;
    return items[Math.floor(this.random() * items.length)];
  }

  // === 능력의 영향 ===

  // source가 target에게 능력의 영향을 주려 할 때 호출. 면역이면 false.
  affect(source: Player | null, target: Player, label: string): boolean {
    if (!source || source === target) return true;
    if (this.flags(target).abilityImmune) {
      this.log(`[${label}] ${target.name}은(는) 능력의 영향을 받지 않습니다.`);
      return false;
    }
    // 한 사용자의 능력은 한 턴에 한 번의 영향으로 센다 (직시 불가 누적 등)
    const sources = this.affectedBy.get(target) ?? [];
    if (sources.includes(source)) return true;
    sources.push(source);
    this.affectedBy.set(target, sources);
    this.abilityOf(target)?.onAffectedByAbility(this, target, source);
    return true;
  }

  // 기본 행동을 바꾸는 효과가 대상의 행동에 닿는지 (면역 / 행동 불변 확인)
  private canChangeAction(source: Player | null, target: Player, label: string): boolean {
    if (source && source !== target && this.flags(target).actionUnaffected) {
      this.log(`[${label}] ${target.name}의 행동은 다른 능력의 영향을 받지 않습니다.`);
      return false;
    }
    return this.affect(source, target, label);
  }

  // 행동 실패: 행동은 시도한 것으로 판정 (방어 게이지 감소, 회피 카운트 증가)
  failAction(source: Player | null, target: Player, label: string): boolean {
    const intent = this.intentOf(target);
    if (intent.action === 'PASS' || intent.failed) return false;
    if (!this.canChangeAction(source, target, label)) return false;
    intent.failed = true;
    this.log(`[${label}] ${target.name}의 ${ACTION_LABEL[intent.action]} 행동이 실패합니다.`);
    return true;
  }

  // 공격 타겟 변경 (타겟 고정이면 무시)
  changeAttackTargets(source: Player | null, attacker: Player, targets: number[], label: string): boolean {
    const intent = this.intentOf(attacker);
    if (intent.action !== 'ATTACK') return false;
    if (this.flags(attacker).targetLocked) {
      this.log(`[${label}] ${attacker.name}의 공격 타겟은 변경되지 않습니다.`);
      return false;
    }
    if (!this.canChangeAction(source, attacker, label)) return false;
    intent.targets = [...targets];
    return true;
  }

  // 행동 자체를 변경
  changeAction(source: Player | null, target: Player, action: BasicActionType, targets: number[], label: string): boolean {
    if (!this.canChangeAction(source, target, label)) return false;
    const intent = this.intentOf(target);
    intent.action = action;
    intent.targets = action === 'ATTACK' ? [...targets] : [];
    intent.selfAttack = false;
    return true;
  }

  // 자기 자신을 공격한 것으로 변경 (기본 행동의 공격은 원래 자신을 타겟으로 할 수 없음)
  makeSelfAttack(source: Player | null, target: Player, label: string): boolean {
    if (!this.changeAction(source, target, 'ATTACK', [target.id], label)) return false;
    this.intentOf(target).selfAttack = true;
    return true;
  }

  // 상태이상 부여 (when: 이번 턴 / 다음 턴)
  applyStatus(source: Player | null, target: Player, effectId: StatusEffectId, stacks: number = 1, when: 'now' | 'next' = 'now', label?: string): boolean {
    if (!this.affect(source, target, label ?? effectId)) return false;
    if (when === 'next') {
      this.statusEffects.scheduleStatusEffect(target.id, effectId, this.turn + 1, 1, stacks);
    } else {
      const duration = effectId === 'will_loss' || effectId === 'doom_sign' || effectId === 'pass_coin' || effectId === 'ghost' ? -1 : 1;
      this.statusEffects.applyStatusEffect(target.id, effectId, duration, stacks);
    }
    return true;
  }

  // 다음 턴 행동 / 능력 봉인
  sealNextTurn(source: Player | null, target: Player, what: SealableAction | 'ABILITY', label: string): boolean {
    const effectId = what === 'ABILITY' ? 'ability_seal' : SEAL_EFFECT[what];
    return this.applyStatus(source, target, effectId, 1, 'next', label);
  }

  emphasize(player: Player, when: 'now' | 'next' = 'now'): void {
    if (when === 'next') {
      this.statusEffects.scheduleStatusEffect(player.id, 'emphasis', this.turn + 1, 1, 1);
    } else if (!this.statusEffects.hasStatusEffect(player.id, 'emphasis')) {
      this.statusEffects.applyStatusEffect(player.id, 'emphasis', 1, 1);
    }
  }

  isEmphasized(player: Player): boolean {
    if (this.emphasizedSnapshot) return this.emphasizedSnapshot.has(player);
    return this.statusEffects.hasStatusEffect(player.id, 'emphasis');
  }

  // 턴 종료 처리로 이번 턴 강조가 만료되기 전에 전체 로그용으로 기록 (엔진 전용)
  captureEmphasis(): void {
    this.emphasizedSnapshot = new Set(this.players.filter(player => this.statusEffects.hasStatusEffect(player.id, 'emphasis')));
  }

  revealAbility(player: Player): void {
    this.flags(player).revealed = true;
  }

  // 이번 턴 전체 로그에 행동하지 않은 것으로 기록 (무응답으로 처리)
  hideAction(player: Player): void {
    this.flags(player).hidden = true;
  }

  // 사용 가능 횟수 획득 (cap: 최대치, 기본은 능력의 최대 사용 횟수)
  gainUses(player: Player, amount: number, label: string, cap?: number): void {
    if (player.abilityUses < 0) return; // 무제한
    const limit = cap ?? player.maxAbilityUses;
    const before = player.abilityUses;
    player.abilityUses = Math.min(limit, player.abilityUses + amount);
    if (player.abilityUses > before) {
      this.log(`[${label}] ${player.name}이(가) 사용 가능 횟수를 얻습니다. (${before} → ${player.abilityUses})`);
    }
  }

  // 번호 교체 (운명 교차)
  swapNumbers(a: Player, b: Player): void {
    this.options.swapNumbers(a, b);
  }

  // === 공격 / 피해 / 회복 ===

  addAttack(attacker: Player, target: Player, options: AttackOptions = {}): Attack {
    const attack: Attack = {
      attacker,
      target,
      damage: 0,
      extra: options.extra ?? true,
      label: options.label,
      pierce: options.pierce ?? false,
      ignoreEvade: options.ignoreEvade ?? false,
      ignoreDealtReduction: options.ignoreDealtReduction ?? false,
      fixedDamage: options.fixedDamage,
      outcome: 'pending'
    };
    this.attacks.push(attack);
    return attack;
  }

  // 공격이 아닌 능력 피해 (방어 / 회피의 영향을 받지 않음)
  dealDamage(source: Player | null, target: Player, amount: number, label: string): boolean {
    if (amount <= 0 || !this.isAlive(target)) return false;
    if (source && source !== target) {
      if (this.flags(target).hpAbilityImmune) {
        this.log(`[${label}] ${target.name}은(는) 체력을 변동시키는 능력의 영향을 받지 않습니다.`);
        return false;
      }
      if (!this.affect(source, target, label)) return false;
    }
    this.addDamage(target, { source, amount, pierce: false, label });
    this.log(`[${label}] ${target.name}에게 ${amount}의 피해를 가합니다.`);
    return true;
  }

  addDamage(target: Player, entry: DamageEntry): void {
    const entries = this.damage.get(target) ?? [];
    entries.push(entry);
    this.damage.set(target, entries);
  }

  // 두 대상이 받는 최종 피해를 평균값으로 동일하게 (동기화)
  linkDamage(a: Player, b: Player): void {
    this.damageLinks.push([a, b]);
  }

  // 체력 회복. 피해 적용 전에는 예약되고, 이후에는 즉시 적용된다.
  heal(target: Player, amount: number, label: string, options: { source?: Player | null } = {}): void {
    if (amount <= 0) return;
    const source = options.source ?? null;
    if (source && source !== target && !this.affect(source, target, label)) return;
    const pending: PendingHeal = { target, amount, label, fromAbility: true };
    if (this.healsFlushed) {
      this.applyHeal(pending);
    } else {
      this.heals.push(pending);
    }
  }

  // 피해·회복이 아닌 직접적인 체력 감소 (능력 자신의 대가 등)
  loseHp(target: Player, amount: number, label: string, minHp: number = 0): number {
    const before = target.hp;
    target.hp = Math.max(Math.min(before, minHp), before - amount);
    const lost = before - target.hp;
    if (lost > 0) {
      this.damageTaken.set(target, (this.damageTaken.get(target) ?? 0) + lost);
      this.log(`[${label}] ${target.name}의 체력이 ${lost} 감소합니다. (${before} → ${target.hp})`);
    }
    return lost;
  }

  private applyHeal(heal: PendingHeal): void {
    const { target, amount, label } = heal;
    if (!this.isAlive(target)) return;
    if (this.isExtreme) {
      this.log(`[극한] ${target.name}은(는) 체력을 회복할 수 없습니다.`);
      return;
    }
    if (heal.fromAbility && this.flags(target).hpAbilityImmune) {
      this.log(`[${label}] ${target.name}은(는) 체력을 변동시키는 능력의 영향을 받지 않습니다.`);
      return;
    }
    const before = target.hp;
    target.hp = Math.min(target.maxHp, target.hp + amount);
    this.log(`[${label}] ${target.name}의 체력을 ${target.hp - before} 회복합니다. (${before} → ${target.hp})`);
  }

  // === 엔진 전용: 피해 합산 및 적용 ===

  // 플레이어별 최종 피해 계산 (받는 피해 증감은 턴 단위로 한 번 적용)
  computeFinalDamage(): Map<Player, number> {
    const result = new Map<Player, number>();
    for (const player of this.players) {
      const entries = this.damage.get(player) ?? [];
      const wasAttacked = player.wasAttacked;
      if (entries.length === 0 && !wasAttacked) continue;

      const flags = this.flags(player);
      const normal = entries.filter(e => !e.pierce).reduce((sum, e) => sum + e.amount, 0);
      const pierced = entries.filter(e => e.pierce).reduce((sum, e) => sum + e.amount, 0);
      const increase = this.statusEffects.getStacks(player.id, 'damage_increase');
      const reduction = this.statusEffects.getStacks(player.id, 'taken_damage_reduction');
      let total = Math.max(0, normal + increase - reduction) + pierced;
      if (flags.fixedTakenDamage !== undefined && total > 0) total = flags.fixedTakenDamage;
      if (flags.damageImmune) total = 0;
      result.set(player, total);
    }

    for (const [a, b] of this.damageLinks) {
      const average = Math.floor(((result.get(a) ?? 0) + (result.get(b) ?? 0)) / 2);
      result.set(a, average);
      result.set(b, average);
      this.log(`[동기화] ${a.name}과(와) ${b.name}이(가) 받는 피해가 ${average}(으)로 동일해집니다.`);
    }
    return result;
  }

  flushHeals(): void {
    this.healsFlushed = true;
    for (const heal of this.heals.splice(0)) {
      this.applyHeal(heal);
    }
  }

  recordDamageTaken(player: Player, amount: number): void {
    if (amount <= 0) return;
    this.damageTaken.set(player, (this.damageTaken.get(player) ?? 0) + amount);
  }

  // === 전체 로그 ===

  // 위키 로그 규칙: 공격 <id> => <id> / 방어 <id> Def / 회피 <id> Evade / 능력 <id> -> <id>, <?>
  buildPublicLog(participants: Player[]): string[] {
    const lines: string[] = [];
    for (const player of [...participants].sort((a, b) => a.id - b.id)) {
      const label = this.isEmphasized(player) ? `"${player.id}"` : `${player.id}`;
      const flags = this.flags(player);
      const intent = this.intentOf(player);
      const lineCount = lines.length;

      if (!flags.hidden) {
        if (intent.failed) {
          lines.push(`${label} Failed!`);
        } else if (intent.action === 'ATTACK') {
          for (const targetId of intent.targets) lines.push(`${label} => ${targetId}`);
        } else if (intent.action === 'DEFEND') {
          lines.push(`${label} Def`);
        } else if (intent.action === 'EVADE') {
          lines.push(`${label} Evade`);
        }
        for (const attack of this.attacks) {
          if (attack.attacker === player && attack.extra && attack.outcome !== 'cancelled') {
            lines.push(`${label} => ${attack.target.id}`);
          }
        }
      }

      const use = this.useOf(player);
      if (flags.revealed && use) {
        const targets = use.targets.length > 0 ? ` ${use.targets.join(', ')}` : '';
        lines.push(`${label} ->${targets}${use.input ? `, ${use.input}` : ''}`);
      }

      // 행동하지 않았어도 강조된 번호는 표시
      if (lines.length === lineCount && this.isEmphasized(player)) {
        lines.push(label);
      }
    }
    return lines;
  }
}
