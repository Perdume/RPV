// 밸런스 시뮬레이션: 실제 턴 엔진(TurnProcessor)으로 휴리스틱 봇끼리 대전시켜 능력별 성적을 집계한다.
// 실행: npm run balance -- --games 2000 --players 10 --profile normal
import { TurnProcessor } from '../../src/utils/turnProcessor';
import { EventSystem } from '../../src/utils/eventSystem';
import { StatusEffectManager } from '../../src/utils/StatusEffectManager';
import { AbilityManager } from '../../src/abilities/AbilityManager';
import { GameState, Player, PlayerAction, PlayerStatus } from '../../src/types/game.types';
import { CAN_USE_ABILITY_WHILE_DEAD_FLAG } from '../../src/engine/TurnContext';

// 무작위 배정 대상 능력 (특수형은 초반 보호로만 얻음, 명세가 가려진 능력 제외). 'none'은 능력 없는 대조군.
export const RANDOM_POOL = [
  'multipleStrike', 'sniperRifle', 'quantumization', 'woundAnalysis', 'shadowInDarkness',
  'synchronize', 'endOfDestruction', 'painfulMemory',
  'swiftCounter', 'discordDissonance', 'liveToDie',
  'greatFailure', 'weaponBreak', 'ghostSummoning', 'confusion', 'preemptivePrediction',
  'targetManipulation', 'suppressedFreedom', 'alzheimer', 'unseeable', 'willLoss',
  'none'
];
export const SPECIAL_POOL = ['risingAshes', 'annihilation', 'playingDead'];
const MAX_TURNS = 60;
const REJECTION_MARKERS = ['사용 조건', '봉인되어', '남은 능력', '사용할 수 없습니다', '패시브 능력'];

export interface Profile {
  name: string;
  attack: number; // 기본 행동 비율 (합 1)
  defend: number;
  evade: number;
  pass: number;
  revenge: number;   // 지난 턴 자신을 공격한 플레이어를 노릴 확률
  police: number;    // 지난 턴 전체 로그에 공격자로 찍힌 플레이어를 노릴 확률 (공동 견제)
  abilityRate: number; // 능력 사용 성향 배수
}

export const PROFILES: Record<string, Profile> = {
  normal: { name: 'normal', attack: 0.55, defend: 0.15, evade: 0.15, pass: 0.15, revenge: 0.5, police: 0, abilityRate: 1 },
  aggressive: { name: 'aggressive', attack: 0.75, defend: 0.1, evade: 0.1, pass: 0.05, revenge: 0.6, police: 0, abilityRate: 1.3 },
  cautious: { name: 'cautious', attack: 0.4, defend: 0.25, evade: 0.2, pass: 0.15, revenge: 0.4, police: 0, abilityRate: 0.7 },
  // Claude 플레이어 관찰 기반: 관망형(Haiku: 미행동 45%, 공격 13%)과 공격형(Sonnet: 공격 40%)
  turtle: { name: 'turtle', attack: 0.15, defend: 0.2, evade: 0.25, pass: 0.4, revenge: 0.8, police: 0.6, abilityRate: 0.7 },
  hawk: { name: 'hawk', attack: 0.45, defend: 0.2, evade: 0.25, pass: 0.1, revenge: 0.7, police: 0.4, abilityRate: 1 }
};

// 시뮬레이션 규칙 옵션 (변형안이 바꿈)
export const simOptions = {
  privateAttackNotice: false, // 피격자가 자신을 공격한 번호를 비공개로 통보받음 (전체 로그와 별개)
  policeScale: 1              // 공동 견제 확률 배수 (보정용)
};

// 전체 로그 해석: "a => b"(짝), "a => ?"(공격자만), "? => b"(대상만)
export function parsePublicAttacks(lines: string[]): { pairs: Array<[number, number]>; attackers: Set<number> } {
  const pairs: Array<[number, number]> = [];
  const attackers = new Set<number>();
  for (const line of lines) {
    const match = line.match(/^"?(\d+|\?)"? => (\d+|\?)$/);
    if (!match) continue;
    const a = match[1] === '?' ? null : Number(match[1]);
    const b = match[2] === '?' ? null : Number(match[2]);
    if (a !== null) attackers.add(a);
    if (a !== null && b !== null) pairs.push([a, b]);
  }
  return { pairs, attackers };
}

// 재현 가능한 난수
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createPlayer(id: number): Player {
  return {
    id, name: `P${id}`, hp: 7, maxHp: 7, defenseGauge: 3, maxDefenseGauge: 3, evadeCount: 0,
    abilityId: '', status: PlayerStatus.ALIVE, statusEffects: [], isPerfectGuard: false, defense: 0,
    maxDefense: 3, evasion: 0, attack: 1, ability: '없음', abilityUses: 0, maxAbilityUses: 0,
    pendingDefenseHeal: 0, hasDefended: false, wasAttacked: false, isAbilitySealed: false,
    isDefenseSealed: false, damageReduction: 0, isGhost: false, currentTurn: 0, noDamageTurns: 0,
    inactiveTurns: 0, isInvincible: false, customFlags: new Map()
  };
}

export function createGameState(players: Player[]): GameState {
  return {
    players, currentTurn: 0, logs: [], isDeathZone: false, turn: 0, survivors: [], deathZone: false,
    currentSession: 'sim', statusEffects: new Map(), customGameFlags: new Map(), delayedEffects: [], gameHistory: []
  };
}

export interface PlayerRecord {
  profile: string;          // 봇 성향
  ability: string;          // 처음 배정된 능력
  finalAbility: string;     // 초반 보호로 바뀐 경우 특수 능력
  rank: number;             // 0 = 가장 먼저 탈락, 1 = 우승 (동시 탈락은 평균)
  won: boolean;
  survivedTurns: number;
  abilityUses: number;      // 실제로 발동한 횟수
  earlyProtection: 'none' | 'heal' | 'replace';
}

export interface GameRecord {
  turns: number;
  winner: string | null;    // 능력 ID, 무승부(전원 탈락) 또는 턴 제한이면 null
  timedOut: boolean;
  firstDeathTurn: number | null;
  retaliation: { afterAttack: [number, number]; afterNoAttack: [number, number] }; // [다음 턴 피격 수, 표본 수]
  players: PlayerRecord[];
}

// 능력에 맞춘 플레이 스타일 (--styles): 기본 행동 선택을 능력에 맞게 바꾼다
export let USE_ABILITY_STYLES = false;
export function setAbilityStyles(enabled: boolean): void {
  USE_ABILITY_STYLES = enabled;
}

class Bot {
  lastAttackers: number[] = [];
  publicAttackers: number[] = [];
  deadSince: number | null = null;

  constructor(private player: Player, private profile: Profile, private rng: () => number) {}

  private chance(p: number): boolean {
    return this.rng() < p;
  }

  private pick<T>(items: T[]): T | undefined {
    return items.length === 0 ? undefined : items[Math.floor(this.rng() * items.length)];
  }

  decide(players: Player[], turn: number, statuses: StatusEffectManager): PlayerAction[] {
    const me = this.player;
    const others = players.filter(p => p !== me && p.status !== PlayerStatus.DEAD);
    const actions: PlayerAction[] = [];
    const abilityId = me.abilityId;

    // 죽은 척 재사용
    if (me.status === PlayerStatus.DEAD) {
      if (me.customFlags.get(CAN_USE_ABILITY_WHILE_DEAD_FLAG) && this.deadSince !== null && turn - this.deadSince >= 2) {
        actions.push({ playerId: me.id, targetId: me.id, untargeted: true, actionType: 'ABILITY' });
      }
      return actions;
    }
    if (others.length === 0) return actions;

    // 기본 행동
    const canDefend = me.defenseGauge > 0 && !me.isDefenseSealed;
    let action: 'ATTACK' | 'DEFEND' | 'EVADE' | 'PASS';
    if (me.hp <= 2 && this.chance(0.6)) {
      action = canDefend ? 'DEFEND' : 'EVADE';
    } else {
      const r = this.rng();
      const p = this.profile;
      action = r < p.attack ? 'ATTACK' : r < p.attack + p.defend ? 'DEFEND' : r < p.attack + p.defend + p.evade ? 'EVADE' : 'PASS';
      if (action === 'DEFEND' && !canDefend) action = 'ATTACK';
    }
    if (USE_ABILITY_STYLES) {
      if (abilityId === 'painfulMemory' && me.hp > 2) action = 'ATTACK'; // 공격을 멈추면 패시브로 체력이 깎임
      if (abilityId === 'endOfDestruction') {
        const doom = statuses.getStacks(me.id, 'doom_sign');
        if (doom < 3 && me.hp > 3) action = canDefend && this.chance(0.5) ? 'DEFEND' : 'PASS'; // 징조를 모은다
      }
    }
    const revenge = this.lastAttackers.map(id => others.find(o => o.id === id)).filter((p): p is Player => !!p);
    const policeTargets = this.publicAttackers.map(id => others.find(o => o.id === id)).filter((p): p is Player => !!p);
    let target = (revenge.length > 0 && this.chance(this.profile.revenge) ? this.pick(revenge)
      : policeTargets.length > 0 && this.chance(this.profile.police * simOptions.policeScale) ? this.pick(policeTargets)
      : this.pick(others))!;

    // 능력
    const rate = this.profile.abilityRate;
    const uses = me.abilityUses;
    const ability = (targetId?: number, extra: Partial<PlayerAction> = {}): PlayerAction => ({
      playerId: me.id, targetId: targetId ?? me.id, untargeted: targetId === undefined, actionType: 'ABILITY', ...extra
    });
    let use: PlayerAction | null = null;
    const negatives = me.statusEffects.filter(e => e.type === 'debuff').length;
    const dead = players.filter(p => p.status === PlayerStatus.DEAD && !p.isGhost && !p.customFlags.get(CAN_USE_ABILITY_WHILE_DEAD_FLAG));

    if (abilityId && abilityId !== 'none' && uses !== 0 && !(me.isAbilitySealed && abilityId !== 'quantumization')) {
      switch (abilityId) {
        case 'multipleStrike':
        case 'sniperRifle':
          if (action === 'ATTACK') use = ability();
          break;
        case 'woundAnalysis':
        case 'shadowInDarkness':
        case 'discordDissonance':
          if (action === 'ATTACK' && this.chance(0.6 * rate)) use = ability();
          break;
        case 'quantumization':
          if (me.hp <= 3 || me.isAbilitySealed || negatives > 0 || this.chance(0.25 * rate)) {
            use = ability();
            action = 'ATTACK';
          }
          break;
        case 'synchronize':
          if (others.length >= 2 && this.chance(0.4 * rate)) {
            const [a, b] = [...others].sort(() => this.rng() - 0.5);
            use = ability(a.id, { additionalTargets: [b.id] });
          }
          break;
        case 'endOfDestruction': {
          const doom = statuses.getStacks(me.id, 'doom_sign');
          if (doom >= 2 && this.chance(0.8 * rate)) {
            action = 'ATTACK';
            const extra = others.filter(o => o !== target).sort(() => this.rng() - 0.5).slice(0, doom).map(o => o.id);
            use = ability(undefined, { abilityInput: extra.join(',') });
          }
          break;
        }
        case 'painfulMemory':
          if (me.hp >= 5 && action === 'ATTACK' && this.chance(0.5 * rate)) use = ability();
          break;
        case 'swiftCounter':
          if (this.chance((me.hp <= 4 ? 0.6 : 0.3) * rate)) {
            use = ability();
            action = 'EVADE';
          }
          break;
        case 'liveToDie':
          if (me.hp <= 4) {
            use = ability();
            action = 'ATTACK';
          }
          break;
        case 'greatFailure':
        case 'alzheimer':
          if (this.chance(0.35 * rate)) use = ability((this.pick(revenge) ?? this.pick(others)!).id);
          break;
        case 'unseeable':
          if (this.chance(0.35 * rate)) use = ability((this.pick(revenge) ?? this.pick(others)!).id);
          break;
        case 'weaponBreak':
          if (canDefend && this.chance(0.3 * rate)) {
            use = ability();
            action = 'DEFEND';
          }
          break;
        case 'ghostSummoning': {
          const ghostTarget = this.pick(dead);
          if (ghostTarget) use = ability(ghostTarget.id);
          break;
        }
        case 'confusion':
          if (this.chance(0.35 * rate)) {
            if (this.chance(0.5)) {
              use = ability(me.id);
              action = 'ATTACK';
            } else {
              action = 'ATTACK';
              use = ability(this.pick(others)!.id);
            }
          }
          break;
        case 'preemptivePrediction':
          if (this.chance(0.4 * rate)) {
            const guess = this.pick(['공격', '공격', '공격', '방어', '회피', '미행동', '능력', '공격, 능력'])!;
            use = ability(this.pick(others)!.id, { abilityInput: guess });
          }
          break;
        case 'targetManipulation':
          if (this.chance(0.2 * rate)) use = ability(undefined, { abilityInput: this.chance(0.5) ? '+' : '-' });
          break;
        case 'suppressedFreedom':
          if (this.chance(0.3 * rate)) use = ability();
          break;
        case 'willLoss': {
          const fresh = others.filter(o => !statuses.hasStatusEffect(o.id, 'will_loss'));
          if (fresh.length > 0 && this.chance(0.5 * rate)) use = ability(this.pick(fresh)!.id);
          break;
        }
        case 'annihilation':
          if (me.hp <= 4 && this.chance(0.6 * rate)) {
            use = ability();
            action = 'PASS';
          }
          break;
        case 'playingDead':
          if (me.hp <= 2) {
            use = ability();
            this.deadSince = turn;
          }
          break;
      }
    }

    if (use) actions.push(use);
    actions.push({ playerId: me.id, targetId: action === 'ATTACK' ? target.id : me.id, actionType: action });
    return actions;
  }
}

export async function playGame(seed: number, playerCount: number, profile: Profile | Profile[], pool: string[] = RANDOM_POOL): Promise<GameRecord> {
  const rng = mulberry32(seed);
  const eventSystem = new EventSystem();
  const statuses = StatusEffectManager.initializeWithEventSystem(eventSystem);
  statuses.clearAllStatusEffects();
  const abilityManager = new AbilityManager(eventSystem);

  const players = Array.from({ length: playerCount }, (_, i) => createPlayer(i + 1));
  const processor = new TurnProcessor(createGameState(players), eventSystem, abilityManager, { random: rng });

  // 능력 배정 (중복 없이)
  const shuffled = [...pool].sort(() => rng() - 0.5);
  const records = new Map<Player, PlayerRecord>();
  players.forEach((player, index) => {
    const abilityId = shuffled[index % shuffled.length];
    if (abilityId !== 'none') {
      abilityManager.assignAbility(player.id, abilityId);
      const instance = abilityManager.getPlayerAbility(player.id)!;
      player.abilityId = abilityId;
      player.ability = instance.name;
      player.abilityUses = instance.startUses;
      player.maxAbilityUses = instance.maxUses;
    } else {
      player.abilityId = 'none';
    }
    records.set(player, {
      profile: '',
      ability: abilityId, finalAbility: abilityId, rank: 0, won: false, survivedTurns: 0, abilityUses: 0, earlyProtection: 'none'
    });
  });

  // 성향: 하나면 전원 같은 성향, 여러 개면 자리마다 무작위
  const profileOf = () => (Array.isArray(profile) ? profile[Math.floor(rng() * profile.length)] : profile);
  const bots = new Map(players.map(player => {
    const p = profileOf();
    records.get(player)!.profile = p.name;
    return [player, new Bot(player, p, rng)] as const;
  }));
  const retaliation = { afterAttack: [0, 0] as [number, number], afterNoAttack: [0, 0] as [number, number] };
  let prevAttackers: Set<Player> | null = null;
  const deathTurn = new Map<Player, number>();
  let turn = 0;

  while (turn < MAX_TURNS) {
    const alive = players.filter(p => p.status !== PlayerStatus.DEAD);
    if (alive.length <= 1) break;
    turn++;

    const actions = players.flatMap(p => bots.get(p)!.decide(players, turn, statuses));
    const result = await processor.processTurn(actions);

    // 능력 발동 집계: 입력했고 거절 로그가 없으면 발동한 것으로 셈
    for (const player of players) {
      const requested = actions.some(a => a.actionType === 'ABILITY' && a.playerId === player.id);
      if (!requested) continue;
      const rejected = result.logs.some(log => log.startsWith(`${player.name}: `) && REJECTION_MARKERS.some(m => log.includes(m)));
      if (!rejected) records.get(player)!.abilityUses++;
    }

    // 공격 후 피격 측정 (실제 공격 기준): 지난 턴 공격한 플레이어가 이번 턴 공격받았는지
    const realAttacks = (result.attacks ?? []).filter(a => a.outcome !== 'cancelled');
    const attackedNow = new Set(realAttacks.map(a => players.find(p => p.id === a.target)).filter((p): p is Player => !!p));
    if (prevAttackers) {
      for (const player of players) {
        if (deathTurn.has(player)) continue;
        const bucket = prevAttackers.has(player) ? retaliation.afterAttack : retaliation.afterNoAttack;
        bucket[1]++;
        if (attackedNow.has(player)) bucket[0]++;
      }
    }
    prevAttackers = new Set(realAttacks.filter(a => !a.extra).map(a => players.find(p => p.id === a.attacker)).filter((p): p is Player => !!p));

    // 지난 턴 공격 정보: 전체 로그(공개) + 변형안에 따라 비공개 피격 통보
    const parsed = parsePublicAttacks(result.publicLog ?? []);
    for (const bot of bots.values()) {
      bot.lastAttackers = [];
      bot.publicAttackers = [...parsed.attackers];
    }
    for (const [a, b] of parsed.pairs) {
      const target = players.find(p => p.id === b);
      if (target) bots.get(target)!.lastAttackers.push(a);
    }
    if (simOptions.privateAttackNotice) {
      for (const a of realAttacks) {
        const target = players.find(p => p.id === a.target);
        if (target && !bots.get(target)!.lastAttackers.includes(a.attacker)) bots.get(target)!.lastAttackers.push(a.attacker);
      }
    }

    // 초반 보호 선택: 절반은 회복, 절반은 특수형 능력으로 교체
    for (const id of result.earlyProtectionCandidates ?? []) {
      const player = players.find(p => p.id === id)!;
      const record = records.get(player)!;
      if (rng() < 0.5) {
        processor.applyEarlyProtection(id, { type: 'heal' });
        record.earlyProtection = 'heal';
      } else {
        const special = SPECIAL_POOL[Math.floor(rng() * SPECIAL_POOL.length)];
        processor.applyEarlyProtection(id, { type: 'replace', abilityId: special });
        record.earlyProtection = 'replace';
        record.finalAbility = special;
      }
    }

    for (const player of players) {
      if (player.status === PlayerStatus.DEAD && !deathTurn.has(player) && !player.customFlags.get(CAN_USE_ABILITY_WHILE_DEAD_FLAG)) {
        deathTurn.set(player, turn);
      }
      if (player.status !== PlayerStatus.DEAD && deathTurn.has(player)) deathTurn.delete(player); // 부활
    }
  }

  // 순위: 늦게 탈락할수록 높음 (생존자는 같은 최고 순위, 동시 탈락은 평균)
  const survivors = players.filter(p => p.status !== PlayerStatus.DEAD);
  const order = [...players].sort((a, b) => (deathTurn.get(a) ?? Infinity) - (deathTurn.get(b) ?? Infinity));
  const keyOf = (p: Player) => deathTurn.get(p) ?? Infinity;
  let index = 0;
  while (index < order.length) {
    let end = index;
    while (end + 1 < order.length && keyOf(order[end + 1]) === keyOf(order[index])) end++;
    const avgPosition = (index + end) / 2;
    for (let i = index; i <= end; i++) {
      records.get(order[i])!.rank = playerCount > 1 ? avgPosition / (playerCount - 1) : 1;
    }
    index = end + 1;
  }

  const timedOut = turn >= MAX_TURNS && survivors.length > 1;
  for (const player of players) {
    const record = records.get(player)!;
    record.survivedTurns = deathTurn.get(player) ?? turn;
    record.won = survivors.length === 1 && survivors[0] === player;
  }

  processor.dispose();
  abilityManager.dispose();
  eventSystem.dispose();

  return {
    turns: turn,
    winner: survivors.length === 1 ? records.get(survivors[0])!.ability : null,
    timedOut,
    firstDeathTurn: deathTurn.size > 0 ? Math.min(...deathTurn.values()) : null,
    retaliation,
    players: [...records.values()]
  };
}
