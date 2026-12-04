import {
  Player,
  PlayerStatus,
  PlayerAction,
  TurnResult,
  GameState,
  ActionType,
  ModifiableEvent,
  GameEventType,
  StatusEffect,
  AttackEvent
} from '../types/game.types';
import { EventSystem } from '../utils/eventSystem';
import { AbilityManager } from '../abilities/AbilityManager';
import { StatusEffectManager, formatStatusEffect } from './StatusEffectManager';
import { DataManager } from './DataManager';
import { GameLogger } from './GameLogger';
import { BaseAbility } from '../abilities/BaseAbility';
import {
  TurnContext,
  Attack,
  AbilityUse,
  BasicActionType,
  SealableAction,
  SEAL_EFFECT,
  ACTION_LABEL,
  FATE_CROSS_TURN_FLAG
} from '../engine/TurnContext';

// 위키 규칙 (https://github.com/Perdume/Numbers-game/wiki/규칙)
export const DEATH_ZONE_INTERVAL = 5;          // 데스존: 매 5턴마다 최대 체력 1 감소
const FOCUS_ATTACK_START_TURN = 3;      // 집중 공격: 3번째 턴부터 적용
const FOCUS_ATTACK_MIN_ATTACKERS = 3;   // 집중 공격: 한 턴에 3명 이상의 공격 타겟
const EARLY_PROTECTION_LAST_TURN = 2;   // 초반 보호: 2번째 턴까지
const EARLY_PROTECTION_MIN_HP = 1;      // 초반 보호: 체력이 이 값 아래로 감소하지 않음
const EARLY_PROTECTION_TRIGGER_HP = 3;  // 초반 보호: 체력이 3 이하로 감소하면 선택지
const EARLY_PROTECTION_HEAL_TO = 5;     // 초반 보호 선택지 1: 체력 5까지 회복
export const EXTREME_START_TURN = 10;          // 극한: 10번째 턴 이후
export const EXTREME_MAX_SURVIVORS = 5;        // 극한: 생존한 플레이어 5명 이하

// 초반 보호 선택지 2로 교체할 수 있는 특수형 능력 (운명 교차, 심판자 제외)
export const EARLY_PROTECTION_ABILITY_IDS = ['risingAshes', 'annihilation', 'playingDead'];

const BASIC_ACTION_TYPES = new Set<ActionType>(['ATTACK', 'DEFEND', 'EVADE', 'PASS']);

// 플레이어 customFlags 키 (번호가 교체되어도 플레이어를 따라감)
export { FATE_CROSS_TURN_FLAG };
const EARLY_PROTECTION_OFFERED_FLAG = 'earlyProtectionOffered';

export type EarlyProtectionChoice =
  | { type: 'heal' }                         // 체력 5 회복 + 다음 턴 한정 운명 교차
  | { type: 'replace'; abilityId: string };  // 특수형 능력으로 교체

// 능력 입력 키워드 → 행동 타입 (대문자로 변환한 값으로 조회)
const ACTION_KEYWORDS = new Map<string, ActionType>([
  ['공격', 'ATTACK'], ['ATTACK', 'ATTACK'], ['A', 'ATTACK'],
  ['방어', 'DEFEND'], ['DEFEND', 'DEFEND'], ['D', 'DEFEND'],
  ['회피', 'EVADE'], ['EVADE', 'EVADE'], ['E', 'EVADE'],
  ['능력', 'ABILITY'], ['ABILITY', 'ABILITY'], ['B', 'ABILITY'],
]);

export class TurnProcessor {
  private gameState: GameState;
  private eventSystem: EventSystem;
  private abilityManager!: AbilityManager; // 🔧 수정: definite assignment assertion
  private statusEffectManager: StatusEffectManager;
  private debugLogs: string[];
  private lastTurnHpChanges: Map<number, number> = new Map(); // 턴 시작 시 체력 기록용
  private debugEnabled: boolean = false; // 상세 콘솔 로그 출력 여부

  // 처리 중인 턴의 상태
  private currentTurnNumber: number = 0;
  private turnLogs: string[] = [];
  private isExtremeActive: boolean = false; // 극한 (턴 시작 시 판정)
  private randomSource: () => number; // 확률 판정 (테스트에서 교체 가능)

  // 🆕 확장된 속성들
  private performanceMetrics: {
    totalTurns: number;
    averageTurnTime: number;
    errorCount: number;
    lastTurnTimestamp: number;
  } = {
    totalTurns: 0,
    averageTurnTime: 0,
    errorCount: 0,
    lastTurnTimestamp: 0
  };

  // 🆕 에러 처리
  private errorThreshold: number = 5; // 에러 임계값
  private isProcessingEnabled: boolean = true; // 처리 활성화 상태

  private gameLogger: GameLogger = new GameLogger();

  constructor(
    gameState: GameState,
    eventSystem: EventSystem,
    abilityManager?: AbilityManager,
    options?: { debug?: boolean; random?: () => number }
  ) {
    this.randomSource = options?.random ?? (() => Math.random());
    this.gameState = gameState;
    this.eventSystem = eventSystem;
    this.debugLogs = [];
    this.debugEnabled = options?.debug ?? false;
    this.statusEffectManager = StatusEffectManager.getInstance();

    // 🔧 AbilityManager 지연 초기화
    if (abilityManager) {
      this.abilityManager = abilityManager;
    } else {
      this.initializeAbilityManager();
    }

    this.syncGameState();
    this.assignPlayerAbilities();
    this.setupEventListeners();
  }

  setDebug(enabled: boolean): void {
    this.debugEnabled = enabled;
  }

  // 디버그 모드일 때만 콘솔에 출력
  private debug(message: string): void {
    if (this.debugEnabled) {
      console.log(message);
    }
  }

  // 🆕 AbilityManager 초기화 메서드
  private initializeAbilityManager(): void {
    this.abilityManager = new AbilityManager(this.eventSystem);
  }

  // 🆕 정리 메서드 추가
  dispose(): void {
    this.debug(`[TURN PROCESSOR] TurnProcessor dispose 시작`);

    // AbilityManager 정리
    this.abilityManager?.dispose();

    // StatusEffectManager 정리
    this.statusEffectManager.clearAllStatusEffects();

    // 데이터 정리
    this.lastTurnHpChanges.clear();
    this.debugLogs = [];

    // 성능 메트릭 리셋
    this.performanceMetrics = {
      totalTurns: 0,
      averageTurnTime: 0,
      errorCount: 0,
      lastTurnTimestamp: 0
    };

    this.debug(`[TURN PROCESSOR] TurnProcessor dispose 완료`);
  }

  private setupEventListeners(): void {
    // 게임 상태 변경 시 AbilityManager 업데이트
    this.eventSystem.on(GameEventType.TURN_START, async () => {
      await this.syncGameState();
      await this.recordHpChanges();
      await this.processTurnStartEffects();
    });

    this.eventSystem.on(GameEventType.TURN_END, async () => {
      await this.syncGameState();
      await this.checkPerfectGuard();
      await this.processTurnEndEffects();
    });

    this.eventSystem.on(GameEventType.ATTACK_ACTION, async () => {
      await this.syncGameState();
    });

    this.eventSystem.on(GameEventType.DEFEND_ACTION, async () => {
      await this.syncGameState();
    });

    this.eventSystem.on(GameEventType.EVADE_ACTION, async () => {
      await this.syncGameState();
    });

    this.eventSystem.on(GameEventType.DEATH, async () => {
      await this.syncGameState();
    });

    // 🆕 새로운 이벤트 리스너들
    this.eventSystem.on(GameEventType.STATUS_EFFECT_APPLIED, async (event) => {
      await this.handleStatusEffectApplied(event);
    });

    this.eventSystem.on(GameEventType.STATUS_EFFECT_REMOVED, async (event) => {
      await this.handleStatusEffectRemoved(event);
    });

    this.eventSystem.on(GameEventType.ABILITY_CHAIN_TRIGGERED, async (event) => {
      await this.handleAbilityChainTriggered(event);
    });
  }

  // 🆕 턴 시작 효과 처리
  private async processTurnStartEffects(): Promise<void> {
    try {
      // 극한: 매 턴 시작시 균열을 1 얻음
      if (this.isExtremeActive) {
        for (const player of this.gameState.players) {
          if (player.status !== PlayerStatus.DEAD) {
            this.statusEffectManager.applyStatusEffect(player.id, 'crack', 3, 1);
          }
        }
      }

      // 상태이상 턴 시작 처리 (시작하는 턴 번호 기준, 예약된 상태이상 포함)
      this.statusEffectManager.processTurnStart(this.gameState.currentTurn + 1);
    } catch (error) {
      this.handleError('턴 시작 효과 처리', error);
    }
  }

  // 🆕 턴 종료 효과 처리
  private async processTurnEndEffects(): Promise<void> {
    try {
      // 상태이상 턴 종료 처리 (지속시간 감소와 만료 제거 포함)
      this.statusEffectManager.processTurnEnd(this.gameState.currentTurn);
    } catch (error) {
      this.handleError('턴 종료 효과 처리', error);
    }
  }

  // 🆕 상태이상 적용 이벤트 처리
  private async handleStatusEffectApplied(event: ModifiableEvent): Promise<void> {
    const data = event.data as { targetId: number; effectId: string; duration: number; stacks: number };
    this.debug(`[이벤트] 상태이상 적용: 플레이어 ${data.targetId}에 ${data.effectId} (${data.duration}턴, ${data.stacks}중첩)`);
  }

  // 🆕 상태이상 제거 이벤트 처리
  private async handleStatusEffectRemoved(event: ModifiableEvent): Promise<void> {
    const data = event.data as { targetId: number; effectId: string };
    this.debug(`[이벤트] 상태이상 제거: 플레이어 ${data.targetId}에서 ${data.effectId}`);
  }

  // 🆕 능력 체인 트리거 이벤트 처리
  private async handleAbilityChainTriggered(event: ModifiableEvent): Promise<void> {
    const data = event.data as { chainId: string; triggerAbility: string };
    this.debug(`[이벤트] 능력 체인 트리거: ${data.chainId} (트리거: ${data.triggerAbility})`);

    // 능력 체인 실행
    await this.abilityManager.executeAbilityChain(data.chainId, event);
  }

  // 🆕 에러 처리
  private handleError(context: string, error: any): void {
    this.performanceMetrics.errorCount++;
    console.error(`[TurnProcessor] ${context} 중 에러:`, error);

    if (this.performanceMetrics.errorCount > this.errorThreshold) {
      this.isProcessingEnabled = false;
      console.warn(`[TurnProcessor] 처리 비활성화됨 (에러 임계값 초과)`);
    }
  }

  // 🆕 성능 측정 시작
  private startPerformanceMeasurement(): void {
    this.performanceMetrics.lastTurnTimestamp = performance.now();
  }

  // 🆕 성능 측정 종료
  private endPerformanceMeasurement(): void {
    const turnTime = performance.now() - this.performanceMetrics.lastTurnTimestamp;
    this.performanceMetrics.totalTurns++;
    this.performanceMetrics.averageTurnTime =
      (this.performanceMetrics.averageTurnTime * (this.performanceMetrics.totalTurns - 1) + turnTime) /
      this.performanceMetrics.totalTurns;
  }

  // 🆕 성능 통계 가져오기
  public getPerformanceStats(): typeof this.performanceMetrics {
    return { ...this.performanceMetrics };
  }

  // 🆕 처리 재활성화
  public reenableProcessing(): void {
    this.isProcessingEnabled = true;
    this.performanceMetrics.errorCount = 0;
  }

  private async recordHpChanges(): Promise<void> {
    // 턴 시작 시 모든 플레이어의 체력 기록
    this.gameState.players.forEach(player => {
      this.lastTurnHpChanges.set(player.id, player.hp);
    });
  }

  private async checkPerfectGuard(): Promise<void> {
    // 턴 종료 시 퍼펙트 가드 체크
    this.debug('[퍼펙트 가드] 턴 종료 시 퍼펙트 가드 조건을 확인합니다.');

    for (const player of this.gameState.players) {
      const startHp = this.lastTurnHpChanges.get(player.id);

      // 퍼펙트 가드 조건 확인
      const hasNoHpChange = startHp !== undefined && startHp === player.hp;
      const hasDefenseGaugeSpace = player.defenseGauge < player.maxDefenseGauge;
      const wasAttackedThisTurn = player.wasAttacked;

      if (this.debugEnabled) {
        this.logPerfectGuardCheck(player, startHp, hasNoHpChange, hasDefenseGaugeSpace);
      }

      // 퍼펙트 가드 조건: [방어를 행동함] + [공격 타겟으로 선택됨] + [체력 변화 없음] + [방어 게이지 여유 있음]
      if (player.hasDefended && wasAttackedThisTurn && hasNoHpChange && hasDefenseGaugeSpace) {
        // 방어 게이지 증가
        const oldDefenseGauge = player.defenseGauge;
        player.defenseGauge++;

        this.turnLogs.push(`[퍼펙트 가드] ${player.name}의 방어 게이지가 1 회복되었습니다. (${oldDefenseGauge} → ${player.defenseGauge})`);

        // 퍼펙트 가드 이벤트 발생 (완료를 기다리지 않음)
        this.eventSystem.emit(this.createEvent(GameEventType.PERFECT_GUARD, {
          player: player.id,
          playerName: player.name,
          oldDefenseGauge,
          newDefenseGauge: player.defenseGauge,
          startHp,
          currentHp: player.hp
        }));
      }
    }

    this.debug('[퍼펙트 가드] 모든 플레이어의 퍼펙트 가드 확인이 완료되었습니다.');
  }

  // 퍼펙트 가드 판정 상세 로그 (디버그 모드 전용)
  private logPerfectGuardCheck(
    player: Player,
    startHp: number | undefined,
    hasNoHpChange: boolean,
    hasDefenseGaugeSpace: boolean
  ): void {
    console.log(`[퍼펙트 가드] ${player.name} (ID: ${player.id}) 체력 변화 확인:`);
    console.log(`  - 턴 시작 시 체력: ${startHp}`);
    console.log(`  - 현재 체력: ${player.hp}`);
    console.log(`  - 체력 변화: ${startHp !== undefined ? (player.hp - startHp) : '알 수 없음'}`);
    console.log(`  - 현재 방어 게이지: ${player.defenseGauge}/${player.maxDefenseGauge}`);
    console.log(`  - 공격을 받았는가: ${player.wasAttacked}`);
    console.log(`  - 방어를 사용했는가: ${player.hasDefended}`);

    if (player.hasDefended && player.wasAttacked && hasNoHpChange && hasDefenseGaugeSpace) {
      console.log(`[퍼펙트 가드] ${player.name}에게 퍼펙트 가드가 적용됩니다!`);
      return;
    }

    console.log(`[퍼펙트 가드] ${player.name}는 퍼펙트 가드 조건을 만족하지 않습니다.`);
    if (!player.hasDefended) {
      console.log(`  - 이유: 이번 턴에 방어를 행동하지 않았습니다`);
    }
    if (!player.wasAttacked) {
      console.log(`  - 이유: 이번 턴에 공격을 받지 않았습니다`);
    }
    if (!hasNoHpChange) {
      console.log(`  - 이유: 체력이 변화했습니다 (${startHp} → ${player.hp})`);
    }
    if (!hasDefenseGaugeSpace) {
      console.log(`  - 이유: 방어 게이지가 최대입니다 (${player.defenseGauge}/${player.maxDefenseGauge})`);
    }
  }

  private async syncGameState(): Promise<void> {
    // 게임 상태를 AbilityManager와 StatusEffectManager에 동기화
    this.abilityManager.setGameState({
      players: this.gameState.players
    });
    this.statusEffectManager.setPlayers(this.gameState.players);
  }

  private addDebugLog(message: string): void {
    this.debugLogs.push(message);
  }

  private findPlayer(playerId: number): Player | undefined {
    return this.gameState.players.find(p => p.id === playerId);
  }

  private countAlivePlayers(): number {
    let count = 0;
    for (const player of this.gameState.players) {
      if (player.status !== PlayerStatus.DEAD) count++;
    }
    return count;
  }

  private getFlags(player: Player): Map<string, any> {
    if (!player.customFlags) {
      player.customFlags = new Map();
    }
    return player.customFlags;
  }

  private isEarlyProtectionTurn(): boolean {
    return this.currentTurnNumber <= EARLY_PROTECTION_LAST_TURN;
  }

  // 플레이어 능력 할당 메서드
  private assignPlayerAbilities(): void {
    // 디버거 플레이어 찾기
    const debuggerPlayer = this.gameState.players.find(p => p.name === '디버거');

    // 디버거 플레이어에게만 Debug 능력 할당 (등록된 경우에만)
    if (debuggerPlayer && this.abilityManager.assignAbility(debuggerPlayer.id, 'debug')) {
      debuggerPlayer.ability = 'debug';
      this.debug(`[능력 할당] ${debuggerPlayer.name}에게 Debug 능력을 할당했습니다.`);
    }

    // 특정 번호에 자동 배정되는 능력 (심판자: 0번)
    for (const ability of this.abilityManager.getAllAbilities()) {
      const number = (ability as BaseAbility).autoAssignNumber;
      if (number === null || number === undefined) continue;
      const player = this.findPlayer(number);
      if (!player || this.abilityManager.getPlayerAbility(player.id)) continue;
      const assignedId = this.abilityManager.assignAbility(player.id, ability.id);
      if (assignedId) {
        player.abilityId = assignedId;
        player.ability = ability.name;
      }
    }
  }

  // 턴 처리 전 백업
  async backupCurrentTurn(): Promise<void> {
    const currentTurn = this.gameState.currentTurn;

    try {
      // 1. 게임 상태 백업
      const gameData = await DataManager.loadGameSession();
      await DataManager.saveGameSnapshot({
        gameState: gameData,
        abilityStates: await this.captureAbilityStates(),
        metadata: {
          timestamp: Date.now(),
          turnNumber: currentTurn
        }
      });

      // 🆕 성능 메트릭 백업
      const performanceData = {
        turnProcessor: this.performanceMetrics,
        abilityManager: this.abilityManager.getPerformanceStats()
      };

      await DataManager.savePerformanceData(currentTurn, performanceData);

    } catch (error) {
      this.handleError('턴 백업', error);
    }
  }

  private async captureAbilityStates(): Promise<Record<string, any>> {
    const states: Record<string, any> = {};

    for (const player of this.gameState.players) {
      const ability = this.abilityManager.getPlayerAbility(player.id);
      if (ability) {
        states[`player_${player.id}`] = {
          abilityId: ability.id,
          cooldown: ability.cooldown,
          isActive: ability.isActive
        };
      }
    }

    return states;
  }

  async processTurn(actions: PlayerAction[]): Promise<TurnResult> {
    // 🆕 처리 비활성화 체크
    if (!this.isProcessingEnabled) {
      throw new Error('턴 처리가 비활성화되었습니다. 에러 임계값을 초과했습니다.');
    }

    // 🆕 성능 측정 시작
    this.startPerformanceMeasurement();

    try {
      const result = await this.processActionsInternal(actions);

      // 🆕 성능 측정 종료
      this.endPerformanceMeasurement();

      return result;
    } catch (error) {
      this.handleError('턴 처리', error);
      throw error;
    }
  }

  private async processActionsInternal(actions: PlayerAction[]): Promise<TurnResult> {
    const logs: string[] = [];
    const turnNumber = this.gameState.currentTurn + 1;
    this.turnLogs = logs;
    this.currentTurnNumber = turnNumber;

    this.debug(`[턴 시작] ${turnNumber}턴이 시작됩니다.`);

    const aliveCount = this.countAlivePlayers();
    logs.push(`=== 턴 ${turnNumber} 시작 ===`);
    logs.push(`입력된 행동 수: ${actions.length}`);
    logs.push(`현재 생존자 수: ${aliveCount}`);

    // 극한 |종막에 수렴한 함수|: 10번째 턴 이후 생존자 5명 이하
    this.isExtremeActive = turnNumber >= EXTREME_START_TURN && aliveCount <= EXTREME_MAX_SURVIVORS;
    if (this.isExtremeActive) {
      logs.push('[극한] 종막에 수렴한 함수: 모든 생존자가 균열을 1 얻으며, 체력을 회복할 수 없고 회피 카운트가 감소하지 않습니다.');
    }

    this.syncAbilityUses();
    for (const player of this.gameState.players) {
      player.wasAttacked = false;
      player.hasDefended = false;
    }

    // 1. 턴 시작 이벤트 (예약된 상태이상 적용, 극한 균열)
    await this.emitTurnStartEvent();

    const ctx = new TurnContext({
      turn: turnNumber,
      players: this.gameState.players,
      logs,
      statusEffects: this.statusEffectManager,
      isExtreme: this.isExtremeActive,
      random: () => this.random(),
      abilityOf: player => this.abilityManager.getPlayerAbility(player.id),
      swapNumbers: (a, b) => this.swapPlayerNumbers(a, b),
      baseEvadeChance: player => this.calculateEvadeChance(player)
    });
    const participants = this.gameState.players.filter(p => p.status !== PlayerStatus.DEAD);

    // 2. 기본 행동 (봉인된 행동은 패스)
    this.buildIntents(ctx, actions);

    // 3. 턴 시작 패시브
    this.forEachAbility(ctx, (ability, owner) => ability.onTurnBegin(ctx, owner));

    // 4. 능력 사용 (우선순위 순)
    await this.processAbilityUses(ctx, actions);
    this.forEachAbility(ctx, (ability, owner) => ability.onAbilitiesResolved(ctx, owner));

    // 5. 공격 목록 확정, 집중 공격 판정
    this.buildBasicAttacks(ctx);
    await this.checkFocusAttack(ctx, turnNumber, logs);

    // 6. 방어 / 회피 선언, 공격 처리
    this.processDeclarations(ctx);
    await this.resolveAttacks(ctx);

    // 7. 피해 합산 및 적용, 회복
    this.forEachAbility(ctx, (ability, owner) => ability.onBeforeDamage(ctx, owner));
    this.applyDamage(ctx);
    ctx.flushHeals();

    // 8. 회피 카운트 증감
    for (const player of this.gameState.players) {
      player.actionType = ctx.actionOf(player);
    }
    this.updateEvadeCounts(ctx, logs);

    // 9. 게임 상태 업데이트, 턴 종료 이벤트 (퍼펙트 가드, 상태이상 턴 종료 처리)
    const isDeathZone = turnNumber >= DEATH_ZONE_INTERVAL;
    this.updateGameState(turnNumber, logs, isDeathZone);
    ctx.captureEmphasis();
    await this.emitTurnEndEvent();
    logs.push(...this.statusEffectManager.drainLogs());
    for (const record of this.statusEffectManager.drainStatusDamage()) {
      const player = this.findPlayer(record.playerId);
      if (!player) continue;
      ctx.statusDamage.push({ player, amount: record.amount, source: record.source });
      ctx.recordDamageTaken(player, record.amount);
    }

    // 10. 데스존, 탈락 판정, 턴 종료 패시브
    this.applyDeathZone(turnNumber, logs);
    await this.resolveEliminations(ctx);
    this.forEachAbility(ctx, (ability, owner) => ability.onTurnFinish(ctx, owner));
    await this.resolveEliminations(ctx);

    // 11. 전체 로그
    const publicLog = ctx.buildPublicLog(participants);
    logs.push('=== 전체 로그 ===', ...publicLog);

    // 12. 상태이상 표시 갱신, 다음 턴 봉인 표시
    this.syncPlayerStatusEffects();
    this.updateStatusEffects(logs);
    this.syncSealFlags(turnNumber + 1);

    // 13. 능력 쿨다운 업데이트
    this.abilityManager.updateCooldowns();

    // 14. 초반 보호 선택지
    const earlyProtectionCandidates = this.findEarlyProtectionCandidates(turnNumber, logs);

    this.debug(`[턴 종료] ${turnNumber}턴이 종료됩니다.`);

    return {
      turnNumber,
      actions,
      logs,
      players: this.gameState.players,
      isDeathZone,
      earlyProtectionCandidates,
      publicLog,
      attacks: ctx.attacks.map(a => ({ attacker: a.attacker.id, target: a.target.id, outcome: a.outcome, extra: a.extra }))
    };
  }

  private random(): number {
    return this.randomSource();
  }

  // 할당된 능력에 맞춰 최대 사용 횟수 동기화 (무제한 능력은 -1)
  private syncAbilityUses(): void {
    for (const [playerId, ability] of this.abilityManager.getAssignedAbilities()) {
      const player = this.findPlayer(playerId);
      if (!player) continue;
      if (ability.unlimited) {
        player.abilityUses = -1;
        player.maxAbilityUses = -1;
      } else {
        player.maxAbilityUses = ability.maxUses;
      }
    }
  }

  // 할당된 능력에 훅 호출 (우선순위 순, 비활성 능력과 탈락한 주인의 능력 제외)
  private forEachAbility(ctx: TurnContext, callback: (ability: BaseAbility, owner: Player) => void): void {
    const entries = this.abilityManager.getAssignedAbilities()
      .map(([, ability]) => ability)
      .sort((a, b) => b.priority - a.priority);
    for (const ability of entries) {
      if (!ability.isActive) continue;
      const owner = ctx.byId(ability.getOwner() ?? undefined);
      if (!owner) continue;
      if (owner.status === PlayerStatus.DEAD && !ability.activeWhileOwnerDead) continue;
      try {
        callback(ability, owner);
      } catch (error) {
        this.handleError(`능력 ${ability.id}`, error);
      }
    }
  }

  private isActionSealed(player: Player, action: SealableAction): boolean {
    if (action === 'DEFEND' && player.isDefenseSealed) return true;
    return this.statusEffectManager.hasStatusEffect(player.id, SEAL_EFFECT[action]);
  }

  private isAbilitySealed(player: Player): boolean {
    return player.isAbilitySealed || this.statusEffectManager.hasStatusEffect(player.id, 'ability_seal');
  }

  // 플레이어별 기본 행동 (입력이 없으면 패스, 봉인된 행동은 할 수 없음)
  private buildIntents(ctx: TurnContext, actions: PlayerAction[]): void {
    for (const player of this.gameState.players) {
      ctx.intentOf(player);
    }
    // 행동이든 능력이든 입력이 하나라도 있으면 응답한 것 (없으면 무응답)
    for (const action of actions) {
      const player = this.findPlayer(action.playerId);
      if (player) ctx.intentOf(player).responded = true;
    }

    const seen = new Set<Player>();
    for (const action of actions) {
      if (!BASIC_ACTION_TYPES.has(action.actionType)) continue;
      const player = this.findPlayer(action.playerId);
      if (!player || player.status === PlayerStatus.DEAD || seen.has(player)) continue;
      seen.add(player);

      const type = action.actionType as BasicActionType;
      if (type !== 'PASS' && this.isActionSealed(player, type)) {
        ctx.log(`${player.name}의 ${ACTION_LABEL[type]} 행동이 봉인되어 행동할 수 없습니다.`);
        continue;
      }
      if (type === 'ATTACK' && (action.targetId === player.id || !this.findPlayer(action.targetId))) {
        ctx.log(`${player.name}의 공격 타겟이 올바르지 않습니다.`);
        continue;
      }
      const intent = ctx.intentOf(player);
      const targets = type === 'ATTACK' ? [action.targetId] : [];
      intent.declaredAction = type;
      intent.action = type;
      intent.declaredTargets = targets;
      intent.targets = [...targets];
    }
  }

  // 능력 입력을 실행할 능력, 대상, 추가 입력으로 해석
  private resolveAbilityRequest(action: PlayerAction): { abilityId?: string; targets: number[]; input: string } | null {
    // 로그 형식 텍스트 입력 지원: "<id> -> <id>, <?>"
    if (action.abilityId?.includes('->')) {
      const [, right = ''] = action.abilityId.split('->');
      const parts = right.split(',').map(part => part.trim()).filter(Boolean);
      const targets = parts.filter(part => /^\d+$/.test(part)).map(Number);
      const input = parts.filter(part => !/^\d+$/.test(part)).join(', ');
      return { targets, input };
    }

    const input = action.abilityInput?.trim() ?? '';
    const inputNumbers = input.split(/[\s,]+/).filter(part => /^\d+$/.test(part)).map(Number);
    const targets = [
      ...(action.untargeted ? [] : [action.targetId]),
      ...(action.additionalTargets ?? []),
      ...inputNumbers
    ];
    return { abilityId: action.abilityId, targets: [...new Set(targets)], input };
  }

  // 능력 사용 처리: 사용 가능 여부 확인 → 우선순위 순으로 발동
  private async processAbilityUses(ctx: TurnContext, actions: PlayerAction[]): Promise<void> {
    for (const action of actions) {
      if (action.actionType !== 'ABILITY') continue;
      const user = this.findPlayer(action.playerId);
      if (!user) continue;

      const request = this.resolveAbilityRequest(action);
      const ownAbility = this.abilityManager.getPlayerAbility(user.id);
      const requestedId = request?.abilityId ? this.abilityManager.resolveAbilityId(request.abilityId) : ownAbility?.id;
      if (!request || !requestedId) {
        ctx.log(`${user.name}의 능력 사용이 실패했습니다. (능력 또는 입력이 없습니다)`);
        continue;
      }

      let ability: BaseAbility | undefined;
      let free = false;
      if (ownAbility && ownAbility.id === requestedId) {
        ability = ownAbility;
      } else {
        const granted = this.abilityManager.createAbility(requestedId);
        if (granted && granted.isGrantedTemporarily(ctx, user)) {
          granted.transferOwner(user.id);
          ability = granted;
          free = true;
        }
      }
      if (!ability) {
        const name = this.abilityManager.getAbility(requestedId)?.name ?? requestedId;
        ctx.log(`${user.name}: ${name}을(를) 사용할 수 없습니다.`);
        continue;
      }

      if (user.status === PlayerStatus.DEAD && !ability.usableWhileDead(ctx, user)) continue;
      free = free || ability.isFreeUse(ctx, user);
      if (!free && this.isAbilitySealed(user) && !ability.usableWhileSealed) {
        ctx.log(`${user.name}: 능력이 봉인되어 사용할 수 없습니다.`);
        continue;
      }
      if (!free && !ability.unlimited && user.abilityUses <= 0) {
        ctx.log(`${user.name}: 남은 능력 사용 횟수가 없습니다.`);
        continue;
      }

      ctx.uses.push({ user, ability, targets: request.targets, input: request.input, free, state: 'pending' });
    }

    const ordered = [...ctx.uses].sort((a, b) => b.ability.priority - a.ability.priority);
    for (const use of ordered) {
      const { user, ability } = use;
      try {
        if (use.state === 'replaced') {
          this.consumeUse(use);
          continue;
        }
        if (use.state !== 'pending') continue;

        const reason = ability.checkRequirement(ctx, use);
        if (reason) {
          use.state = 'rejected';
          ctx.log(`${user.name}: ${ability.name} 사용 조건을 만족하지 않습니다. (${reason})`);
          continue;
        }

        const result = await ability.activate(ctx, use);
        if (result && typeof result === 'object') {
          use.state = 'rejected';
          ctx.log(`${user.name}: ${result.rejected}`);
          continue;
        }
        use.state = 'activated';
        this.consumeUse(use);
        ctx.log(`${user.name}: ${result || `${ability.name}을(를) 사용합니다.`}`);
      } catch (error) {
        use.state = 'rejected';
        this.handleError(`능력 ${ability.id} 사용`, error);
        ctx.log(`${user.name}의 능력 사용 중 오류가 발생했습니다.`);
      }
    }
  }

  private consumeUse(use: AbilityUse): void {
    if (use.free || use.ability.unlimited || use.user.abilityUses < 0) return;
    use.user.abilityUses = Math.max(0, use.user.abilityUses - 1);
  }

  // 기본 행동의 공격을 공격 목록 앞에 둠 (능력으로 추가된 공격은 뒤에)
  private buildBasicAttacks(ctx: TurnContext): void {
    const extras = ctx.attacks.splice(0);
    for (const player of this.gameState.players) {
      if (player.status === PlayerStatus.DEAD) continue;
      const intent = ctx.intentOf(player);
      if (intent.action !== 'ATTACK' || intent.failed) continue;
      for (const targetId of intent.targets) {
        const target = this.findPlayer(targetId);
        if (target && (target !== player || intent.selfAttack)) ctx.addAttack(player, target, { extra: false });
      }
    }
    ctx.attacks.push(...extras);
  }

  // 집중 공격: 3번째 턴부터, 한 턴에 3명 이상의 공격 타겟이 되면
  // 이번 턴 "받는 피해 1 감소", 다음 턴 "가하는 피해 1 증가"
  private async checkFocusAttack(ctx: TurnContext, turnNumber: number, logs: string[]): Promise<void> {
    if (turnNumber < FOCUS_ATTACK_START_TURN) return;

    const attackersByTarget = new Map<Player, Set<Player>>();
    for (const attack of ctx.attacks) {
      const attackers = attackersByTarget.get(attack.target) ?? new Set<Player>();
      attackers.add(attack.attacker);
      attackersByTarget.set(attack.target, attackers);
    }

    for (const [target, attackers] of attackersByTarget) {
      if (target.status === PlayerStatus.DEAD || attackers.size < FOCUS_ATTACK_MIN_ATTACKERS) continue;

      this.statusEffectManager.applyStatusEffect(target.id, 'taken_damage_reduction', 1, 1);
      this.statusEffectManager.scheduleStatusEffect(target.id, 'dealt_damage_increase', turnNumber + 1, 1, 1);
      logs.push(`[집중 공격] ${target.name}이(가) ${attackers.size}명의 공격 타겟이 되어 이번 턴 받는 피해가 1 감소하고, 다음 턴 가하는 피해가 1 증가합니다.`);

      await this.emitEvent(GameEventType.FOCUS_ATTACK, { player: target.id, attackers: [...attackers].map(p => p.id), turn: turnNumber });
    }
  }

  // 방어 / 회피 선언: 실패한 행동도 시도한 것으로 판정 (방어 게이지 감소, 회피 카운트 증가)
  private processDeclarations(ctx: TurnContext): void {
    for (const player of this.gameState.players) {
      if (player.status === PlayerStatus.DEAD) continue;
      const intent = ctx.intentOf(player);

      if (intent.action === 'DEFEND') {
        if (player.defenseGauge <= 0) {
          ctx.log(`${player.name}의 방어게이지가 부족해 방어에 실패했습니다.`);
          intent.failed = true;
          continue;
        }
        player.defenseGauge--;
        player.hasDefended = !intent.failed;
      } else if (intent.action === 'EVADE') {
        if (ctx.flags(player).noEvadeCountGain) continue;
        player.evadeCount++;
        ctx.log(`${player.name}의 회피카운트가 증가했습니다. (현재 회피카운트: ${player.evadeCount})`);
      }
    }
  }

  // 가하는 피해: 공격력 + 가하는 피해 증가 - 가하는 피해 감소 (최소 0), 혼선 등 배수 적용
  private calculateDamage(ctx: TurnContext, attack: Attack): number {
    if (attack.fixedDamage !== undefined) return attack.fixedDamage;
    const attacker = attack.attacker;
    const flags = ctx.flags(attacker);
    const increase = this.statusEffectManager.getStacks(attacker.id, 'dealt_damage_increase');
    const ignoreReduction = attack.ignoreDealtReduction || flags.ignoreDealtReduction;
    const reduction = ignoreReduction ? 0 : this.statusEffectManager.getStacks(attacker.id, 'damage_reduction');
    return Math.max(0, attacker.attack + increase - reduction) * flags.valueMultiplier;
  }

  private async resolveAttacks(ctx: TurnContext): Promise<void> {
    const blocksUsed = new Map<Player, number>();

    for (const attack of ctx.attacks) {
      const { attacker } = attack;
      if (attacker.status === PlayerStatus.DEAD && !attacker.isGhost) {
        attack.outcome = 'cancelled';
        continue;
      }

      const event = await this.emitEvent(GameEventType.BEFORE_ATTACK, {
        attacker: attacker.id,
        target: attack.target.id,
        damage: this.calculateDamage(ctx, attack),
        attackerPlayer: attacker,
        targetPlayer: attack.target
      });
      const data = event.data as AttackEvent;
      if (event.cancelled || data.attackSuccess === false) {
        attack.outcome = 'cancelled';
        ctx.log(`${attacker.name}의 공격이 취소되었습니다.`);
        continue;
      }
      if (data.newTarget !== undefined) {
        const newTarget = this.findPlayer(data.newTarget);
        if (newTarget) attack.target = newTarget;
      }
      attack.damage = data.newDamage ?? data.damage;

      const target = attack.target;
      if (target.status === PlayerStatus.DEAD) {
        attack.outcome = 'cancelled';
        continue;
      }

      ctx.log(`${attacker.name}이(가) ${target.name}을(를) 공격합니다! (데미지: ${attack.damage})${attack.label ? ` [${attack.label}]` : ''}`);
      target.wasAttacked = true;

      const pierce = attack.pierce || ctx.flags(attacker).pierce;
      const targetIntent = ctx.intentOf(target);

      // 방어: 공격을 1회 확정적으로 무효화 (혼선 등으로 값이 배가되면 그만큼)
      const blockCapacity = ctx.flags(target).valueMultiplier;
      if (!pierce && target.hasDefended && (blocksUsed.get(target) ?? 0) < blockCapacity) {
        blocksUsed.set(target, (blocksUsed.get(target) ?? 0) + 1);
        attack.outcome = 'defended';
        ctx.log(`${target.name}이(가) 방어로 공격을 무효화했습니다!`);
        await this.emitEvent(GameEventType.DEFEND_ACTION, { player: target.id, defenseGauge: target.defenseGauge, damageReduction: 1 });
      } else if (!pierce && !attack.ignoreEvade && targetIntent.action === 'EVADE' && !targetIntent.failed) {
        const chance = ctx.evadeChanceOf(target);
        const ignored = ctx.flags(attacker).ignoreEvadeBelow100 && chance < 100;
        const success = !ignored && this.random() * 100 < chance;
        await this.emitEvent(GameEventType.AFTER_EVADE, { player: target.id, attacker: attacker.id, success, chance });
        if (ignored) {
          ctx.log(`${attacker.name}의 공격이 ${target.name}의 회피를 무시합니다.`);
        }
        if (success) {
          attack.outcome = 'evaded';
          ctx.log(`${target.name}이(가) 회피에 성공했습니다!`);
        }
      }

      if (attack.outcome === 'pending') {
        attack.outcome = 'hit';
        ctx.addDamage(target, { source: attacker, amount: attack.damage, pierce, label: '공격' });
        await this.emitAfterAttackEvent(attacker.id, target.id, attack.damage);
      }

      this.forEachAbility(ctx, (ability, owner) => ability.onAttackResolved(ctx, owner, attack));
    }
  }

  // 합산한 최종 피해 적용 (초반 보호 중에는 체력 하한 유지)
  private applyDamage(ctx: TurnContext): void {
    for (const [player, damage] of ctx.computeFinalDamage()) {
      if (damage <= 0 || player.status === PlayerStatus.DEAD) continue;
      const oldHp = player.hp;
      player.hp -= damage;
      if (this.isEarlyProtectionTurn() && player.hp < EARLY_PROTECTION_MIN_HP) {
        player.hp = Math.min(oldHp, EARLY_PROTECTION_MIN_HP);
        ctx.log(`[초반 보호] ${player.name}의 체력이 ${EARLY_PROTECTION_MIN_HP} 아래로 감소하지 않습니다.`);
      }
      ctx.recordDamageTaken(player, oldHp - player.hp);
      ctx.log(`${player.name}이(가) ${damage}의 피해를 받았습니다. (체력: ${oldHp} → ${player.hp})`);
    }
  }

  // 회피 카운트: 회피 +1 (선언 시 반영), 방어 +0, 그 외 -1 (극한에서는 감소하지 않음)
  private updateEvadeCounts(ctx: TurnContext, logs: string[]): void {
    if (this.isExtremeActive) return;

    for (const player of this.gameState.players) {
      if (player.status === PlayerStatus.DEAD || player.evadeCount === 0) continue;
      const action = ctx.actionOf(player);
      if (action === 'EVADE' || action === 'DEFEND') continue;

      player.evadeCount--;
      logs.push(`${player.name}의 회피카운트가 감소했습니다. (현재 회피카운트: ${player.evadeCount})`);
    }
  }

  // 체력이 0 이하인 생존자 탈락 처리 (초반 보호, 능력의 탈락 저항 확인)
  private async resolveEliminations(ctx: TurnContext): Promise<void> {
    for (const player of this.gameState.players) {
      if (player.status === PlayerStatus.DEAD || player.hp > 0) continue;

      if (this.isEarlyProtectionTurn()) {
        player.hp = EARLY_PROTECTION_MIN_HP;
        ctx.log(`[초반 보호] ${player.name}의 체력이 ${EARLY_PROTECTION_MIN_HP} 아래로 감소하지 않습니다.`);
        continue;
      }

      const ability = this.abilityManager.getPlayerAbility(player.id);
      if (ability?.isActive && ability.preventElimination(ctx, player)) continue;

      const beforeDeathEvent = await this.emitBeforeDeathEvent(player.id);
      if (beforeDeathEvent.cancelled) {
        player.hp = Math.max(1, player.hp);
        ctx.log(`${player.name}의 사망이 방지되었습니다!`);
        continue;
      }

      player.hp = 0;
      player.status = PlayerStatus.DEAD;
      ctx.eliminated.push(player);
      ctx.log(`${player.name}이(가) 사망했습니다!`);
      await this.emitAfterDeathEvent(player.id);
    }
  }

  // 다음 턴 봉인 여부를 화면 표시용 플래그에 반영
  private syncSealFlags(nextTurn: number): void {
    for (const player of this.gameState.players) {
      player.isAbilitySealed = this.statusEffectManager.isScheduled(player.id, 'ability_seal', nextTurn);
      player.isDefenseSealed = this.statusEffectManager.isScheduled(player.id, 'defend_seal', nextTurn);
    }
  }

  // 번호(id)를 교체하고 번호 기준으로 관리되는 데이터도 함께 옮김
  private swapPlayerNumbers(playerA: Player, playerB: Player): void {
    const idA = playerA.id;
    const idB = playerB.id;
    playerA.id = idB;
    playerB.id = idA;

    this.abilityManager.swapPlayers(idA, idB);
    this.statusEffectManager.swapPlayers(idA, idB);

    const startHpA = this.lastTurnHpChanges.get(idA);
    const startHpB = this.lastTurnHpChanges.get(idB);
    if (startHpA !== undefined) this.lastTurnHpChanges.set(idB, startHpA);
    if (startHpB !== undefined) this.lastTurnHpChanges.set(idA, startHpB);

    this.gameState.players.sort((a, b) => a.id - b.id);
  }

  // 회피 확률 (최소 0%): 5 * ((생존한 플레이어 수) - 2*(본인의 회피 카운트))%
  private calculateEvadeChance(player: Player): number {
    const chance = 5 * (this.countAlivePlayers() - player.evadeCount * 2);
    return Math.max(0, chance);
  }

  // 데스존: 매 5턴마다 생존자의 최대 체력 1 감소
  private applyDeathZone(turnNumber: number, logs: string[]): void {
    if (turnNumber % DEATH_ZONE_INTERVAL !== 0) return;

    for (const player of this.gameState.players) {
      if (player.status === PlayerStatus.DEAD) continue;
      player.maxHp = Math.max(0, player.maxHp - 1);
      player.hp = Math.min(player.hp, player.maxHp);
    }
    logs.push(`[데스존] ${turnNumber}턴 종료: 모든 생존자의 최대 체력이 1 감소합니다.`);
  }

  // 초반 보호: 2턴 안에 체력이 3 이하까지 감소한 플레이어는 선택지를 얻음 (1회)
  private findEarlyProtectionCandidates(turnNumber: number, logs: string[]): number[] {
    if (turnNumber > EARLY_PROTECTION_LAST_TURN) return [];

    const candidates: number[] = [];
    for (const player of this.gameState.players) {
      const startHp = this.lastTurnHpChanges.get(player.id);
      const hasDecreased = startHp !== undefined && player.hp < startHp;
      if (player.status === PlayerStatus.DEAD || !hasDecreased || player.hp > EARLY_PROTECTION_TRIGGER_HP) continue;

      const flags = this.getFlags(player);
      if (flags.get(EARLY_PROTECTION_OFFERED_FLAG)) continue;

      flags.set(EARLY_PROTECTION_OFFERED_FLAG, true);
      candidates.push(player.id);
      logs.push(`[초반 보호] ${player.name}의 체력이 ${EARLY_PROTECTION_TRIGGER_HP} 이하로 감소해 선택지를 얻습니다.`);
    }
    return candidates;
  }

  // 초반 보호 선택지 2로 고를 수 있는 특수형 능력 목록
  public getEarlyProtectionAbilityOptions(): Array<{ id: string; name: string }> {
    return EARLY_PROTECTION_ABILITY_IDS.flatMap(id => {
      const ability = this.abilityManager.getAbility(id);
      return ability ? [{ id, name: ability.name }] : [];
    });
  }

  // 초반 보호 선택 적용 (턴 사이에 GM이 입력) - 결과 로그 메시지를 반환
  public applyEarlyProtection(playerId: number, choice: EarlyProtectionChoice): string {
    const player = this.findPlayer(playerId);
    if (!player) {
      throw new Error(`플레이어를 찾을 수 없습니다: ${playerId}`);
    }

    if (choice.type === 'heal') {
      // 1. 체력을 5까지 회복하고, 다음 턴에 한정해서 운명 교차 적용
      const nextTurn = this.gameState.currentTurn + 1;
      player.hp = Math.min(player.maxHp, Math.max(player.hp, EARLY_PROTECTION_HEAL_TO));
      this.getFlags(player).set(FATE_CROSS_TURN_FLAG, nextTurn);
      return `[초반 보호] ${player.name}: 체력을 ${EARLY_PROTECTION_HEAL_TO}까지 회복하고, ${nextTurn}턴에 한해 운명 교차를 사용할 수 있습니다.`;
    }

    // 2. 특수형 능력들 중 하나로 교체 (운명 교차, 심판자 제외)
    if (!EARLY_PROTECTION_ABILITY_IDS.includes(choice.abilityId)) {
      throw new Error(`초반 보호로 교체할 수 없는 능력입니다: ${choice.abilityId}`);
    }
    const assignedAbilityId = this.abilityManager.assignAbility(player.id, choice.abilityId);
    const ability = assignedAbilityId ? this.abilityManager.getAbility(assignedAbilityId) : undefined;
    if (!assignedAbilityId || !ability) {
      throw new Error(`능력을 찾을 수 없습니다: ${choice.abilityId}`);
    }

    player.abilityId = assignedAbilityId;
    player.ability = ability.name;
    const assigned = this.abilityManager.getPlayerAbility(player.id);
    player.abilityUses = assigned?.unlimited ? -1 : (assigned?.startUses ?? ability.maxUses);
    player.maxAbilityUses = assigned?.unlimited ? -1 : ability.maxUses;
    return `[초반 보호] ${player.name}: 능력을 ${ability.name}(으)로 교체했습니다.`;
  }

  // 화면 표시용으로 StatusEffectManager의 상태이상을 플레이어에 반영
  private syncPlayerStatusEffects(): void {
    for (const player of this.gameState.players) {
      player.statusEffects = this.statusEffectManager.getPlayerStatusEffects(player.id).map(effect => ({ ...effect }));
    }
  }

  private updateStatusEffects(logs: string[]): void {
    this.gameState.players.forEach(player => {
      if (player.statusEffects.length > 0) {
        logs.push(`[상태이상] ${player.name}: ${player.statusEffects.map(formatStatusEffect).join(', ')}`);
      }
    });
  }

  private updateGameState(turnNumber: number, logs: string[], isDeathZone: boolean): void {
    this.gameState.currentTurn = turnNumber;
    this.gameState.isDeathZone = isDeathZone;
  }

  // Phase 2: 입력 파싱 확장
  /**
   * 입력 텍스트를 파싱하여 PlayerAction[]으로 변환
   * 예시: "1 -> 2", "1 -> 3,5", "1 -> 2,공격,능력"
   */
  public parseAbilityInput(input: string): PlayerAction[] {
    const actions: PlayerAction[] = [];
    const lines = input.split(/\n|;/).map(line => line.trim()).filter(Boolean);
    for (const line of lines) {
      // 예시: "1 -> 2,5,공격,예측"
      const [left, right] = line.split('->').map(s => s.trim());
      if (!left || !right) continue;
      const playerId = parseInt(left, 10);
      if (isNaN(playerId)) continue;
      // 오른쪽 파싱: "2,5,공격,예측"
      const parts = right.split(',').map(s => s.trim());
      const targetIds: number[] = [];
      let actionType: ActionType = 'ATTACK';
      let abilityId: string | undefined = undefined;
      let prediction: any = undefined;
      for (const part of parts) {
        if (/^\d+$/.test(part)) {
          targetIds.push(parseInt(part, 10));
          continue;
        }
        const upperPart = part.toUpperCase();
        const keywordType = ACTION_KEYWORDS.get(upperPart);
        if (keywordType) {
          actionType = keywordType;
        } else if (part.startsWith('예측') || upperPart.startsWith('PREDICT')) {
          prediction = { action: part, abilityUse: actionType === 'ABILITY' };
        } else {
          // abilityId로 간주
          abilityId = part;
        }
      }
      // 다중 타겟 지원
      if (targetIds.length === 0) targetIds.push(playerId); // 자기 자신
      for (const targetId of targetIds) {
        actions.push({
          playerId,
          targetId,
          actionType,
          abilityId,
          prediction
        });
      }
    }
    return actions;
  }

  // Phase 2: 이벤트 발생 메서드들
  private createEvent(type: GameEventType, data: unknown): ModifiableEvent {
    return {
      type,
      timestamp: Date.now(),
      data,
      cancelled: false,
      modified: false
    };
  }

  private async emitEvent(type: GameEventType, data: unknown): Promise<ModifiableEvent> {
    const event = this.createEvent(type, data);
    await this.eventSystem.emit(event);
    return event;
  }

  private async emitTurnStartEvent(): Promise<void> {
    await this.emitEvent(GameEventType.TURN_START, {
      turn: this.gameState.currentTurn + 1,
      players: this.gameState.players
    });
  }

  private async emitTurnEndEvent(): Promise<void> {
    await this.emitEvent(GameEventType.TURN_END, {
      turn: this.gameState.currentTurn,
      players: this.gameState.players
    });
  }

  private async emitAfterAttackEvent(attacker: number, target: number, damage: number, isCritical: boolean = false): Promise<void> {
    await this.emitEvent(GameEventType.AFTER_ATTACK, {
      attacker,
      target,
      damage,
      isCritical,
      finalDamage: damage
    });
  }

  private async emitBeforeDeathEvent(playerId: number): Promise<ModifiableEvent> {
    const player = this.findPlayer(playerId);

    if (!player) {
      throw new Error(`플레이어를 찾을 수 없습니다: ${playerId}`);
    }

    return this.emitEvent(GameEventType.BEFORE_DEATH, {
      playerId,
      player,
      currentHp: player.hp,
      maxHp: player.maxHp
    });
  }

  private async emitAfterDeathEvent(playerId: number, killer?: number): Promise<void> {
    await this.emitEvent(GameEventType.AFTER_DEATH, {
      playerId,
      killer,
      turn: this.gameState.currentTurn
    });
  }

  private async emitBeforeHealEvent(playerId: number, healAmount: number): Promise<ModifiableEvent> {
    const player = this.findPlayer(playerId);

    if (!player) {
      throw new Error(`플레이어를 찾을 수 없습니다: ${playerId}`);
    }

    return this.emitEvent(GameEventType.BEFORE_HEAL, {
      playerId,
      player,
      healAmount,
      currentHp: player.hp,
      maxHp: player.maxHp
    });
  }

  private async emitAfterHealEvent(playerId: number, healAmount: number, finalHealAmount: number): Promise<void> {
    await this.emitEvent(GameEventType.AFTER_HEAL, {
      playerId,
      healAmount,
      finalHealAmount
    });
  }

  // 로그 포맷 메서드
  private formatActionForLog(action: PlayerAction, turn: number): string {
    return this.gameLogger.formatAction(action, turn);
  }

  // 행동 숨김
  public hidePlayerAction(playerId: number, turn: number): void {
    this.gameLogger.hidePlayerAction(playerId, turn);
  }

  // 가짜 행동 기록
  public recordFakeAction(playerId: number, turn: number, fakeAction: string): void {
    this.gameLogger.recordFakeAction(playerId, turn, fakeAction);
  }

  // 능력 사용 공개
  public revealAbilityUse(playerId: number, turn: number): void {
    this.gameLogger.revealAbilityUse(playerId, turn);
  }
}
