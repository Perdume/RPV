import { TurnProcessor } from '../utils/turnProcessor';
import { EventSystem } from '../utils/eventSystem';
import { StatusEffectManager } from '../utils/StatusEffectManager';
import { AbilityManager } from './AbilityManager';
import { GameState, Player, PlayerAction, PlayerStatus, StatusEffectId } from '../types/game.types';
import { CAN_USE_ABILITY_WHILE_DEAD_FLAG, STATUS_HIDDEN_TURN_FLAG } from '../engine/TurnContext';
import { parsePrediction } from './PreemptivePrediction';

// 능력 명세 (위키 능력‐시즌 3) 기준 테스트

function createPlayer(id: number, overrides: Partial<Player> = {}): Player {
  return {
    id,
    name: `P${id}`,
    hp: 7,
    maxHp: 7,
    defenseGauge: 3,
    maxDefenseGauge: 3,
    evadeCount: 0,
    abilityId: '',
    status: PlayerStatus.ALIVE,
    statusEffects: [],
    isPerfectGuard: false,
    defense: 0,
    maxDefense: 3,
    evasion: 0,
    attack: 1,
    ability: '없음',
    abilityUses: 0,
    maxAbilityUses: 0,
    pendingDefenseHeal: 0,
    hasDefended: false,
    wasAttacked: false,
    isAbilitySealed: false,
    isDefenseSealed: false,
    damageReduction: 0,
    isGhost: false,
    currentTurn: 0,
    noDamageTurns: 0,
    inactiveTurns: 0,
    isInvincible: false,
    customFlags: new Map(),
    ...overrides
  };
}

function createGameState(players: Player[], completedTurns: number): GameState {
  return {
    players,
    currentTurn: completedTurns,
    logs: [],
    isDeathZone: false,
    turn: completedTurns,
    survivors: [],
    deathZone: false,
    currentSession: 'test',
    statusEffects: new Map(),
    customGameFlags: new Map(),
    delayedEffects: [],
    gameHistory: []
  };
}

const attack = (playerId: number, targetId: number): PlayerAction => ({ playerId, targetId, actionType: 'ATTACK' });
const defend = (playerId: number): PlayerAction => ({ playerId, targetId: playerId, actionType: 'DEFEND' });
const evade = (playerId: number): PlayerAction => ({ playerId, targetId: playerId, actionType: 'EVADE' });
const pass = (playerId: number): PlayerAction => ({ playerId, targetId: playerId, actionType: 'PASS' });
const ability = (playerId: number, targetId?: number, extra: Partial<PlayerAction> = {}): PlayerAction => ({
  playerId,
  targetId: targetId ?? playerId,
  untargeted: targetId === undefined,
  actionType: 'ABILITY',
  ...extra
});

describe('능력 (시즌 3 명세)', () => {
  let eventSystem: EventSystem;
  let statusEffects: StatusEffectManager;
  let abilityManager: AbilityManager;
  let processor: TurnProcessor;
  let players: Player[];
  let randomValue: number;

  // 기본: 5명, 5턴이 끝난 상태에서 6턴 처리. 확률 판정 값 0.99 (회피 실패, 무작위 선택은 마지막 후보)
  function setup(
    playerCount: number = 5,
    options: { completedTurns?: number; overrides?: Record<number, Partial<Player>>; firstId?: number } = {}
  ): void {
    const firstId = options.firstId ?? 1;
    players = Array.from({ length: playerCount }, (_, index) =>
      createPlayer(firstId + index, options.overrides?.[firstId + index]));
    processor = new TurnProcessor(createGameState(players, options.completedTurns ?? 5), eventSystem, abilityManager, {
      random: () => randomValue
    });
  }

  function give(playerId: number, abilityId: string, uses?: number): void {
    const assigned = abilityManager.assignAbility(playerId, abilityId);
    expect(assigned).toBe(abilityId);
    const player = p(playerId);
    const instance = abilityManager.getPlayerAbility(playerId)!;
    player.abilityId = abilityId;
    player.ability = instance.name;
    player.abilityUses = uses ?? instance.startUses;
  }

  const p = (id: number): Player => players.find(player => player.id === id)!;
  const stacks = (id: number, effectId: StatusEffectId): number => statusEffects.getStacks(id, effectId);
  const turn = (actions: PlayerAction[]) => processor.processTurn(actions);

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    randomValue = 0.99;
    eventSystem = new EventSystem();
    statusEffects = StatusEffectManager.initializeWithEventSystem(eventSystem);
    statusEffects.clearAllStatusEffects();
    abilityManager = new AbilityManager(eventSystem);
  });

  afterEach(() => {
    processor.dispose();
    abilityManager.dispose();
    eventSystem.dispose();
    jest.restoreAllMocks();
  });

  describe('공통', () => {
    it('플레이어마다 능력 인스턴스가 따로 생성된다', () => {
      setup();
      give(1, 'confusion');
      give(2, 'confusion');
      expect(abilityManager.getPlayerAbility(1)).not.toBe(abilityManager.getPlayerAbility(2));
    });

    it('사용 조건을 만족하지 않으면 사용 횟수를 소모하지 않는다', async () => {
      setup();
      give(1, 'multipleStrike');

      const result = await turn([ability(1)]);

      expect(p(1).abilityUses).toBe(3);
      expect(result.logs.some(log => log.includes('사용 조건을 만족하지 않습니다'))).toBe(true);
    });

    it('명세의 시작 / 최대 사용 횟수', () => {
      setup();
      const expected: Record<string, [number, number]> = {
        multipleStrike: [3, 3], sniperRifle: [2, 2], quantumization: [3, 3], woundAnalysis: [3, 3],
        shadowInDarkness: [3, 3], synchronize: [3, 3], endOfDestruction: [3, 3], painfulMemory: [3, 3],
        swiftCounter: [2, 2], discordDissonance: [2, 2], liveToDie: [1, 1], greatFailure: [1, 1],
        weaponBreak: [2, 2], ghostSummoning: [2, 2], confusion: [1, 2], preemptivePrediction: [2, 2],
        targetManipulation: [1, 1], suppressedFreedom: [2, 2], alzheimer: [1, 2], unseeable: [1, 2],
        willLoss: [2, 2], risingAshes: [4, 4], annihilation: [4, 4], playingDead: [1, 1]
      };
      for (const [id, [start, max]] of Object.entries(expected)) {
        const instance = abilityManager.createAbility(id)!;
        expect([id, instance.startUses, instance.maxUses]).toEqual([id, start, max]);
      }
      expect(abilityManager.createAbility('fateCross')!.unlimited).toBe(true);
      expect(abilityManager.createAbility('judge')!.unlimited).toBe(true);
    });
  });

  describe('공격형', () => {
    it('다중 타격: 방어 / 회피를 하지 않은 무작위 플레이어에게 추가 공격', async () => {
      setup();
      give(1, 'multipleStrike');

      const result = await turn([ability(1), attack(1, 2), defend(3), evade(4)]);

      expect(p(2).hp).toBe(6);
      expect(p(5).hp).toBe(6); // 후보 P2, P5 중 무작위 (마지막)
      expect(p(1).abilityUses).toBe(2);
      expect(result.publicLog).toEqual(expect.arrayContaining(['1 => 2', '1 => 5']));
    });

    it('다중 타격 패시브: 5번째 턴 시작시 사용 가능 횟수 1 획득', async () => {
      setup(5, { completedTurns: 4 });
      give(1, 'multipleStrike', 1);
      await turn([]);
      expect(p(1).abilityUses).toBe(2);
    });

    it('저격소총: 타겟이 공격하면 그 대상에게까지 1의 피해', async () => {
      setup();
      give(1, 'sniperRifle');
      await turn([ability(1), attack(1, 2), attack(2, 3)]);
      expect(p(2).hp).toBe(6);
      expect(p(3).hp).toBe(5); // P2의 공격 1 + 연쇄 1
    });

    it('저격소총: 타겟이 방어하면 균열과 다음 턴 능력 봉인, 능력을 쓰면 공개와 회복', async () => {
      setup(5, { overrides: { 1: { hp: 5 } } });
      give(1, 'sniperRifle');
      give(2, 'willLoss');

      const result = await turn([ability(1), attack(1, 2), defend(2), ability(2, 3)]);

      expect(stacks(2, 'crack')).toBe(1);
      expect(p(2).isAbilitySealed).toBe(true);
      expect(p(1).hp).toBe(6);
      expect(result.publicLog).toContain('2 -> 3');
    });

    it('저격소총 패시브: 5번째 턴 시작시 최대치로 재충전', async () => {
      setup(5, { completedTurns: 4 });
      give(1, 'sniperRifle', 0);
      await turn([]);
      expect(p(1).abilityUses).toBe(2);
    });

    it('양자화: 봉인 중에도 사용, 부정적 상태이상 제거, 방어 무시, 능력 면역, 강조', async () => {
      setup(5, { overrides: { 1: { isAbilitySealed: true } } });
      give(1, 'quantumization');
      give(3, 'alzheimer');
      statusEffects.applyStatusEffect(1, 'crack', 3, 2);

      const result = await turn([ability(1), attack(1, 2), defend(2), ability(3, 1)]);

      expect(p(1).abilityUses).toBe(2);
      expect(stacks(1, 'crack')).toBe(0);
      expect(p(2).hp).toBe(6); // 방어 무시
      expect(result.publicLog).toContain('"1" => 2');
      expect(result.logs.some(log => log.includes('P1은(는) 능력의 영향을 받지 않습니다'))).toBe(true);
    });

    it('상처 파악: 공격 성공시 균열 부여', async () => {
      setup();
      give(1, 'woundAnalysis');
      await turn([ability(1), attack(1, 2)]);
      expect(stacks(2, 'crack')).toBe(1);
    });

    it('상처 파악 패시브: 균열이 있는 타겟을 맞히면 균열 1 추가', async () => {
      setup();
      give(1, 'woundAnalysis');
      statusEffects.applyStatusEffect(2, 'crack', 3, 1);
      await turn([attack(1, 2)]);
      expect(stacks(2, 'crack')).toBe(2);
    });

    it('상처 파악: 자신에게 균열이 있으면 균열 1과 가하는 피해 1 증가', async () => {
      setup();
      give(1, 'woundAnalysis');
      statusEffects.applyStatusEffect(1, 'crack', 3, 1);
      await turn([ability(1), attack(1, 2)]);
      expect(p(2).hp).toBe(5);
      expect(stacks(1, 'crack')).toBe(2);
    });

    it('어둠 속 그림자 패시브: 공격 타겟이 변경되지 않음', async () => {
      setup();
      give(1, 'shadowInDarkness');
      give(3, 'targetManipulation');
      await turn([attack(1, 2), ability(3, undefined, { abilityInput: '+' })]);
      expect(p(2).hp).toBe(6);
    });

    it('어둠 속 그림자: 가하는 피해 감소와 100% 미만 회피 무시', async () => {
      setup();
      give(1, 'shadowInDarkness');
      statusEffects.applyStatusEffect(1, 'damage_reduction', 1, 1);
      randomValue = 0; // 회피 판정이면 성공했을 값
      await turn([ability(1), attack(1, 2), evade(2)]);
      expect(p(2).hp).toBe(6);
    });

    it('어둠 속 그림자: 타겟이 방어했다면 균열 부여', async () => {
      setup();
      give(1, 'shadowInDarkness');
      await turn([ability(1), attack(1, 2), defend(2)]);
      expect(stacks(2, 'crack')).toBe(1);
    });

    it('동기화: 두 대상의 최종 피해를 평균값(버림)으로 동일하게, 두 대상 강조', async () => {
      setup();
      give(1, 'synchronize');
      const result = await turn([ability(1, 2, { additionalTargets: [3] }), attack(4, 2), attack(5, 2)]);
      expect(p(2).hp).toBe(6);
      expect(p(3).hp).toBe(6);
      expect(result.publicLog).toEqual(expect.arrayContaining(['"2"', '"3"']));
    });

    it('끝의 파멸: 공격하지 않은 턴마다 징조, 소모해 추가 타겟 / 피해 증가 / 회복', async () => {
      setup(5, { overrides: { 1: { hp: 5 } } });
      give(1, 'endOfDestruction');
      await turn([]);
      await turn([]);
      expect(stacks(1, 'doom_sign')).toBe(2);

      await turn([ability(1, undefined, { abilityInput: '3' }), attack(1, 2)]);

      expect(p(2).hp).toBe(4); // 1 + 징조 2
      expect(p(3).hp).toBe(4);
      expect(p(1).hp).toBe(6); // 2/2 = 1 회복
      expect(stacks(1, 'doom_sign')).toBe(0);
    });

    it('잠식되는 고통의 기억: 체력 감소, 다음 턴 피해 증가 / 능력 봉인 / 강조, 패시브 2 피해 증가', async () => {
      setup();
      give(1, 'painfulMemory');

      await turn([ability(1), attack(1, 2)]);
      expect(p(1).hp).toBe(3); // 0~4 중 4
      expect(stacks(2, 'crack')).toBe(1);
      expect(p(1).isAbilitySealed).toBe(true);

      // 가하는 피해 = 1 + 다음 턴 증가 1 + 이전 턴 감소한 체력 4 = 6
      const result = await turn([attack(1, 2)]);
      expect(p(2)).toMatchObject({ hp: 0, status: PlayerStatus.DEAD });
      expect(result.publicLog).toContain('"1" => 2');
    });

    it('잠식되는 고통의 기억 패시브 1: 연속 2턴 공격하지 않으면 턴 시작시 체력 1 감소', async () => {
      setup();
      give(1, 'painfulMemory');
      await turn([]);
      await turn([]);
      await turn([]);
      expect(p(1).hp).toBe(6);
    });

    it('잠식되는 고통의 기억 패시브 3: 다른 플레이어가 탈락하면 [2 + 탈락자 수] 회복 (1회)', async () => {
      setup(5, { overrides: { 1: { hp: 2 }, 3: { hp: 1 } } });
      give(1, 'painfulMemory');
      await turn([attack(1, 3)]);
      expect(p(3).status).toBe(PlayerStatus.DEAD);
      expect(p(1).hp).toBe(5);
    });
  });

  describe('방어형', () => {
    it('날렵한 반격: 회피 100% 고정 (회피 카운트 증가 없음), 공격자 1명에게 1의 피해', async () => {
      setup();
      give(1, 'swiftCounter');
      await turn([ability(1), evade(1), attack(2, 1)]);
      expect(p(1).hp).toBe(7);
      expect(p(1).evadeCount).toBe(0);
      expect(p(2).hp).toBe(6);
    });

    it('날렵한 반격: 공격자가 2명 이상이면 균열과 다음 턴 능력 봉인', async () => {
      setup();
      give(1, 'swiftCounter');
      await turn([ability(1), evade(1), attack(2, 1), attack(3, 1)]);
      expect(stacks(2, 'crack')).toBe(1);
      expect(p(3).isAbilitySealed).toBe(true);
    });

    it('날렵한 반격 패시브: 공격받지 않았다면 사용 횟수를 돌려받음', async () => {
      setup();
      give(1, 'swiftCounter');
      await turn([ability(1)]);
      expect(p(1).abilityUses).toBe(2);
    });

    it('불협화음: 타겟의 공격을 자신에게 옮기고, 자신을 공격한 플레이어들끼리 내림차순으로 공격', async () => {
      setup();
      give(1, 'discordDissonance');
      await turn([ability(1), attack(1, 2), attack(2, 3), attack(4, 1)]);
      // P2의 공격이 P1로 옮겨짐 → P1을 공격한 P4, P2가 서로 공격 (4 → 2, 2 → 4)
      expect(p(1).hp).toBe(7);
      expect(p(3).hp).toBe(7);
      expect(p(2).hp).toBe(5);
      expect(p(4).hp).toBe(6);
    });

    it('불협화음 패시브 예시: (1 -> 2, 2 -> 3, 3 -> 2) => (1 -> 3, 2 -> 3, 3 -> 1)', async () => {
      setup();
      give(2, 'discordDissonance');
      const result = await turn([attack(1, 2), attack(2, 3), attack(3, 2)]);
      expect(result.publicLog).toEqual(['1 => 3', '2 => 3', '3 => 1']);
      expect([p(1).hp, p(2).hp, p(3).hp]).toEqual([6, 7, 5]);
    });

    it('불협화음 패시브: 3명 이상이면 자신을 공격한 번호의 내림차순으로 (5 → 4 → 1 → 5)', async () => {
      setup();
      give(2, 'discordDissonance');
      const result = await turn([attack(1, 2), attack(4, 2), attack(5, 2)]);
      expect(result.publicLog).toEqual(['1 => 5', '4 => 1', '5 => 4']);
      expect(p(2).hp).toBe(7);
    });

    it('불협화음: 타겟이 공격하지 않으면 사용 횟수를 돌려받음', async () => {
      setup();
      give(1, 'discordDissonance');
      await turn([ability(1), attack(1, 2), defend(2)]);
      expect(p(1).abilityUses).toBe(2);
    });

    it('불협화음 패시브: 2명 이상에게 공격받으면 발동하고 2턴의 재사용 기간', async () => {
      setup();
      give(1, 'discordDissonance');
      await turn([attack(2, 1), attack(3, 1)]);
      expect(p(1).hp).toBe(7);
      await turn([attack(2, 1), attack(3, 1)]);
      expect(p(1).hp).toBe(5);
    });

    it('살고자 하면 죽고..: 공격 성공시 회복하고 이번 턴 피해를 받지 않으며, 공격은 다른 능력의 영향을 받지 않음', async () => {
      setup(5, { overrides: { 1: { hp: 4 } } });
      give(1, 'liveToDie');
      give(4, 'greatFailure');
      const result = await turn([ability(1), attack(1, 2), attack(3, 1), ability(4, 1)]);
      expect(p(2).hp).toBe(6);
      expect(p(1).hp).toBe(5);
      expect(result.publicLog).toContain('"1" => 2');
    });

    it('살고자 하면 죽고..: 체력 4 초과면 사용할 수 없음', async () => {
      setup();
      give(1, 'liveToDie');
      await turn([ability(1), attack(1, 2)]);
      expect(p(1).abilityUses).toBe(1);
    });
  });

  describe('디버프형', () => {
    it('대실패: 능력을 쓴 대상은 그 능력이 "모든 플레이어 체력 1 회복"으로 대체', async () => {
      setup(5, { overrides: { 1: { hp: 5 }, 2: { hp: 5 }, 3: { hp: 5 } } });
      give(1, 'greatFailure');
      give(2, 'multipleStrike');
      await turn([ability(1, 2), ability(2), attack(2, 3)]);
      expect(p(2).abilityUses).toBe(2);
      expect(p(1).hp).toBe(6);
      expect(p(3).hp).toBe(5); // 공격 1 + 회복 1
    });

    it('대실패: 능력을 쓰지 않은 대상은 행동 실패 (Failed!)', async () => {
      setup();
      give(1, 'greatFailure');
      const result = await turn([ability(1, 2), attack(2, 3)]);
      expect(p(3).hp).toBe(7);
      expect(result.publicLog).toContain('2 Failed!');
    });

    it('무장 파열: 행동별로 다음 턴 피해 감소, 방어 / 회피 실패와 봉인 (자신 포함), 받는 피해 1 감소', async () => {
      setup();
      give(1, 'weaponBreak');
      await turn([ability(1), defend(1), attack(2, 3), defend(3), evade(4), attack(5, 1)]);
      expect(p(1).hp).toBe(7); // 자신의 방어도 실패하지만 받는 피해 1 감소
      expect(p(1).defenseGauge).toBe(2);
      expect(p(3).hp).toBe(6);
      expect(p(3).isDefenseSealed).toBe(true);
      expect(p(4).evadeCount).toBe(1);

      // 다음 턴: P2 가하는 피해 2 감소, P4 가하는 피해 1 감소, P3 방어 봉인
      const next = await turn([attack(2, 5), attack(4, 5), defend(3)]);
      expect(p(5).hp).toBe(7);
      expect(next.logs).toContain('P3의 방어 행동이 봉인되어 행동할 수 없습니다.');
    });

    it('원귀 강령: 탈락자를 체력 1의 원귀로 부활, 다음 턴부터 방어 / 회피하지 않은 무작위 플레이어 공격', async () => {
      setup(5, { overrides: { 5: { status: PlayerStatus.DEAD, hp: 0 } } });
      give(1, 'ghostSummoning');
      await turn([ability(1, 5)]);
      expect(p(5)).toMatchObject({ status: PlayerStatus.ALIVE, hp: 1, isGhost: true });

      const result = await turn([defend(4)]);
      expect(p(3).hp).toBe(6); // 후보 P1, P2, P3 중 마지막
      expect(result.publicLog).toContain('5 => 3');
    });

    it('원귀: 체력을 변동시키는 능력의 영향을 받지 않음', async () => {
      setup(5, { overrides: { 5: { status: PlayerStatus.DEAD, hp: 0 } } });
      give(1, 'ghostSummoning');
      give(2, 'sniperRifle');
      await turn([ability(1, 5)]);
      await turn([ability(2), attack(2, 3), attack(3, 5), defend(1), defend(4)]);
      expect(p(5).hp).toBe(0); // P3의 공격은 받지만 저격소총 연쇄 피해는 받지 않음 → 1 - 1
    });

    it('혼선: 대상의 행동을 자신의 행동으로 변경하고 강조', async () => {
      setup();
      give(1, 'confusion');
      const result = await turn([ability(1, 2), attack(1, 3), defend(2)]);
      expect(p(3).hp).toBe(5);
      expect(result.publicLog).toContain('"2" => 3');
    });

    it('혼선 (자신): 로그에 행동하지 않은 것으로 기록되고 모든 값이 2배', async () => {
      setup();
      give(1, 'confusion');
      const result = await turn([ability(1, 1), attack(1, 2)]);
      expect(p(2).hp).toBe(5);
      expect(result.publicLog.some(line => line.startsWith('1 '))).toBe(false);
    });

    it('혼선 패시브: 공격 / 방어 / 회피를 전부 1번씩 하면 사용 횟수 1 획득', async () => {
      setup();
      give(1, 'confusion');
      await turn([attack(1, 2)]);
      await turn([defend(1)]);
      await turn([evade(1)]);
      expect(p(1).abilityUses).toBe(2);
    });

    it('선제 예측: 행동 예측 성공시 행동 실패와 다음 턴 봉인', async () => {
      setup();
      give(1, 'preemptivePrediction');
      const result = await turn([ability(1, 2, { abilityInput: '공격, 능력' }), attack(2, 3)]);
      expect(p(3).hp).toBe(7);
      expect(result.logs.some(log => log.includes('행동 예측 성공') && log.includes('능력 예측 실패'))).toBe(true);

      const next = await turn([attack(2, 3)]);
      expect(next.logs).toContain('P2의 공격 행동이 봉인되어 행동할 수 없습니다.');
    });

    it('선제 예측: 능력 예측 성공시 체력 1 회복과 대상의 다음 턴 능력 봉인', async () => {
      setup(5, { overrides: { 1: { hp: 5 } } });
      give(1, 'preemptivePrediction');
      give(2, 'willLoss');
      await turn([ability(1, 2, { abilityInput: '능력' }), ability(2, 3), attack(2, 3)]);
      expect(p(1).hp).toBe(6);
      expect(p(2).isAbilitySealed).toBe(true);
      expect(p(3).hp).toBe(6); // 능력만 예측했으므로 행동은 실패하지 않음
    });

    it('선제 예측: 미행동은 패스를 고른 경우에만 맞고, 무응답은 미행동이 아님', async () => {
      setup();
      give(1, 'preemptivePrediction');
      const chosen = await turn([ability(1, 2, { abilityInput: '미행동' }), pass(2)]);
      expect(chosen.logs.some(log => log.includes('행동 예측 성공 (미행동)'))).toBe(true);

      const silent = await turn([ability(1, 3, { abilityInput: '미행동' })]);
      expect(silent.logs.some(log => log.includes('P3 - 행동 예측 실패'))).toBe(true);
    });

    it('선제 예측 입력 해석: 공격 / 방어 / 회피 / 미행동 / 능력', () => {
      expect(parsePrediction('공격')).toEqual({ action: 'ATTACK', ability: false });
      expect(parsePrediction('방어')).toEqual({ action: 'DEFEND', ability: false });
      expect(parsePrediction('회피, 능력')).toEqual({ action: 'EVADE', ability: true });
      expect(parsePrediction('미행동')).toEqual({ action: 'PASS', ability: false });
      expect(parsePrediction('능력')).toEqual({ action: undefined, ability: true });
    });

    it('타겟 조작: 자신을 제외한 모든 플레이어의 공격 타겟을 ±1 조정', async () => {
      setup();
      give(1, 'targetManipulation');
      await turn([ability(1, undefined, { abilityInput: '+' }), attack(2, 3), attack(3, 1), attack(1, 4)]);
      expect(p(3).hp).toBe(7);
      expect(p(4).hp).toBe(5); // P1의 공격 + P2의 공격(3 → 4)
      expect(p(2).hp).toBe(6); // P3의 공격(1 → 2)
    });

    it('억압된 자유: 방어 / 회피한 n번은 n번 자신을 공격한 것으로 변경', async () => {
      setup();
      give(1, 'suppressedFreedom');
      const result = await turn([ability(1), defend(2), evade(3), attack(4, 5)]);
      expect(p(1).hp).toBe(7);
      expect(p(2).hp).toBe(6);
      expect(p(2).defenseGauge).toBe(3); // 방어하지 않은 것이 됨
      expect(p(3).hp).toBe(6);
      expect(p(3).evadeCount).toBe(0);
      expect(p(5).hp).toBe(6); // 공격한 플레이어는 영향 없음
      expect(result.publicLog).toEqual(expect.arrayContaining(['2 => 2', '3 => 3']));
    });

    it('억압된 자유 패시브: 누적 3턴 행동하지 않으면 사용 횟수 1 획득', async () => {
      setup();
      give(1, 'suppressedFreedom', 0);
      await turn([]);
      await turn([attack(1, 2)]);
      await turn([]);
      await turn([]);
      expect(p(1).abilityUses).toBe(1);
    });

    it('알츠하이머: 대상의 행동을 로그에서 지우고 다음 턴 무작위 상태이상 두 종류', async () => {
      setup();
      give(1, 'alzheimer');
      const result = await turn([ability(1, 2), attack(2, 3)]);
      expect(p(3).hp).toBe(6);
      expect(result.publicLog.some(line => line.startsWith('2 '))).toBe(false);
      expect(p(2).isAbilitySealed).toBe(true);
      expect(p(2).customFlags.get(STATUS_HIDDEN_TURN_FLAG)).toEqual({ turn: 7, onlyAbilitySeal: true });

      await turn([]);
      expect(stacks(2, 'damage_increase')).toBe(0); // 7턴에만 유효 → 턴 종료시 만료
    });

    it('알츠하이머 패시브: 피해를 누적 2 받을 때마다 사용 횟수 1 획득', async () => {
      setup();
      give(1, 'alzheimer', 0);
      await turn([attack(2, 1)]);
      await turn([attack(2, 1)]);
      expect(p(1).abilityUses).toBe(1);
    });

    it('직시 불가: 대상의 행동 실패, 자신에게 피해를 준 플레이어와 대상에게 보복', async () => {
      setup();
      give(1, 'unseeable');
      const result = await turn([ability(1, 2), attack(2, 1), attack(3, 1)]);
      expect(p(1).hp).toBe(6);
      expect(p(2).hp).toBe(6);
      expect(p(3).hp).toBe(6);
      expect(result.publicLog).toEqual(expect.arrayContaining(['"2" Failed!', '"3" => 1']));

      const next = await turn([attack(3, 4), ability(3, 4)]);
      expect(next.logs).toContain('P3의 공격 행동이 봉인되어 행동할 수 없습니다.');
      expect(p(3).hp).toBe(7 - 1); // 다음 턴 받는 피해 1 증가는 공격받지 않았으므로 미적용
    });

    it('직시 불가 패시브: 능력의 영향을 받으면 그 능력 사용이 전체 로그에 나타남', async () => {
      setup();
      give(1, 'unseeable');
      give(2, 'willLoss');
      const result = await turn([ability(2, 1)]);
      expect(result.publicLog).toContain('2 -> 1');
    });

    it('전의 상실: 3의 배수 턴 시작시 가하는 피해 1 감소 또는 받는 피해 1 증가', async () => {
      setup(5, { completedTurns: 1 });
      give(1, 'willLoss');
      await turn([ability(1, 2)]);
      expect(statusEffects.hasStatusEffect(2, 'will_loss')).toBe(true);
      await turn([attack(3, 2)]);
      expect(p(2).hp).toBe(5); // 3턴: 받는 피해 1 증가
    });

    it('전의 상실 패시브 2: 짝수 턴 시작시 사용 횟수가 0이면 1 획득', async () => {
      setup(5, { completedTurns: 3 });
      give(1, 'willLoss', 0);
      await turn([]);
      expect(p(1).abilityUses).toBe(1);
    });
  });

  describe('특수', () => {
    it('다시 불타는 잿더미: 체력 0이면 탈락 저항, [1 + 남은 횟수] 회복과 최대 체력 제한', async () => {
      setup(5, { overrides: { 1: { hp: 1 } } });
      give(1, 'risingAshes');
      await turn([attack(2, 1)]);
      expect(p(1)).toMatchObject({ status: PlayerStatus.ALIVE, hp: 5, maxHp: 7, abilityUses: 3 });
    });

    it('다시 불타는 잿더미: 회복량은 최대 체력을 넘지 않음', async () => {
      setup(5, { overrides: { 1: { hp: 1, maxHp: 3 } } });
      give(1, 'risingAshes');
      await turn([attack(2, 1)]);
      expect(p(1)).toMatchObject({ status: PlayerStatus.ALIVE, hp: 3, maxHp: 3, abilityUses: 3 });
    });

    it('다시 불타는 잿더미: 연속 2턴 피해를 받지 않으면 비활성화', async () => {
      setup(5, { overrides: { 1: { hp: 1 } } });
      give(1, 'risingAshes');
      await turn([]);
      await turn([]);
      await turn([attack(2, 1)]);
      expect(p(1).status).toBe(PlayerStatus.DEAD);
    });

    it('소멸: 행동하지 않을 때 모든 피해 / 능력 면역, 공격자 수에 따라 회복과 반격', async () => {
      setup(5, { overrides: { 1: { hp: 3 } } });
      give(1, 'annihilation');
      await turn([ability(1), attack(2, 1), attack(3, 1), attack(4, 1)]);
      expect(p(1).hp).toBe(5);
      expect([p(2).hp, p(3).hp, p(4).hp]).toEqual([6, 6, 6]);
    });

    it('소멸: 행동했다면 사용할 수 없음', async () => {
      setup();
      give(1, 'annihilation');
      await turn([ability(1), attack(1, 2)]);
      expect(p(1).abilityUses).toBe(4);
    });

    it('죽은 척: 즉시 탈락 상태, 재사용하면 경과한 턴 수만큼 회복하고 다음 턴 참가', async () => {
      setup(5, { overrides: { 1: { hp: 4 } } });
      give(1, 'playingDead');
      const first = await turn([ability(1), attack(1, 2)]);
      expect(p(1).status).toBe(PlayerStatus.DEAD);
      expect(p(1).customFlags.get(CAN_USE_ABILITY_WHILE_DEAD_FLAG)).toBe(true);
      expect(first.publicLog.some(line => line.startsWith('1 '))).toBe(false);
      expect(p(2).hp).toBe(7);

      await turn([]);
      await turn([ability(1)]);
      expect(p(1)).toMatchObject({ status: PlayerStatus.ALIVE, hp: 6 });
    });

    it('죽은 척: 5번째 턴 종료시 자동으로 재사용', async () => {
      setup(5, { overrides: { 1: { hp: 1 } } });
      give(1, 'playingDead');
      await turn([ability(1)]);
      for (let i = 0; i < 4; i++) await turn([]);
      expect(p(1).status).toBe(PlayerStatus.DEAD);
      await turn([]);
      expect(p(1)).toMatchObject({ status: PlayerStatus.ALIVE, hp: 6 });
    });

    it('심판자: 0번 자동 배정, 행동하지 않은 플레이어에게 패스코인을 주고 공격, 매 턴 체력 5000', async () => {
      setup(4, { firstId: 0 });
      const result = await turn([attack(2, 0)]);

      expect(abilityManager.getPlayerAbility(0)?.id).toBe('judge');
      expect(p(0)).toMatchObject({ hp: 4999, maxHp: 5000, abilityUses: -1 }); // 턴 시작시 5000 회복 후 피해
      expect(p(1).hp).toBe(6);
      expect(p(2).hp).toBe(7);
      expect(stacks(1, 'pass_coin')).toBe(1);
      expect(stacks(2, 'pass_coin')).toBe(0);
      expect(result.publicLog).toContain('0 => 1');

      await turn([attack(2, 3)]);
      expect(p(0).hp).toBe(5000);
    });

    it('심판자: 패스코인은 무응답에게만 (미행동을 고른 플레이어는 대상 아님)', async () => {
      setup(4, { firstId: 0 });
      await turn([pass(1)]);
      expect(stacks(1, 'pass_coin')).toBe(0);
      expect(p(1).hp).toBe(7);
      expect(stacks(2, 'pass_coin')).toBe(1);
      expect(p(2).hp).toBe(6);
    });

    it('심판자: 능력으로 행동하지 않은 것으로 기록되면 무응답으로 보고 패스코인 적용', async () => {
      setup(4, { firstId: 0 });
      give(1, 'alzheimer');
      give(3, 'confusion');
      await turn([ability(1, 2), attack(2, 1), ability(3, 3), attack(3, 1)]);
      expect(stacks(1, 'pass_coin')).toBe(0);
      expect(stacks(2, 'pass_coin')).toBe(1); // 알츠하이머 대상
      expect(stacks(3, 'pass_coin')).toBe(1); // 혼선 (자신)
    });

    it('행동하지 않음 조건은 미행동과 무응답을 모두 포함', async () => {
      setup();
      give(1, 'suppressedFreedom', 0);
      await turn([pass(1)]);  // 미행동
      await turn([]);         // 무응답
      await turn([pass(1)]);
      expect(p(1).abilityUses).toBe(1);
    });

    it('심판자: 패스코인이 3이 되면 받는 피해가 100으로 고정, 행동하면 제거', async () => {
      setup(4, { firstId: 0 });
      await turn([]);
      await turn([]);
      expect(stacks(2, 'pass_coin')).toBe(2);

      await turn([attack(2, 0)]);
      expect(p(1)).toMatchObject({ hp: 0, status: PlayerStatus.DEAD }); // 패스코인 3 → 피해 100
      expect(stacks(2, 'pass_coin')).toBe(0);
      expect(p(2).hp).toBe(5);
    });
  });
});
