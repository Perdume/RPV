// 가상 플레이어(Claude)에게 주는 규칙과 매 턴 메시지
import { readFileSync } from 'fs';
import { join } from 'path';

const WIKI_DIR = join(process.cwd(), 'tools', 'llm-players', 'wiki'); // npm run으로 저장소 루트에서 실행

function wiki(file: string): string {
  return readFileSync(join(WIKI_DIR, file), 'utf8').replace(/\r/g, '');
}

// 게임 규칙 + 기본 행동 + 플레이어 + 시즌 3 능력 명세 (모든 플레이어 공통, 프롬프트 캐시 대상)
export function buildRulesPrompt(): string {
  const rules = wiki('rules.md').split('_**플레이 외 특수 규칙**_')[0]; // 게임 밖 운영 규칙(밴 등)은 제외
  const sections = [
    '너는 익명 숫자 생존 게임 "Numbers Game"의 플레이어다. 아래는 이 게임의 공식 위키 내용이다.',
    '# 규칙\n' + rules,
    wiki('basic-actions.md'),
    '# 플레이어\n' + wiki('player.md'),
    '# 능력 (시즌 3)\n' + wiki('abilities-season3.md'),
    `# 이 시뮬레이션의 처리 기준
- 목표: 마지막까지 살아남는 단 한 명이 되는 것. 같은 턴에 마지막 생존자들이 모두 탈락하면 우승자 없음.
- 모든 플레이어의 행동과 능력은 동시에 제출되고 한꺼번에 처리된다.
- 행동하지 않음에는 두 가지가 있다. 미행동(PASS)은 아무것도 하지 않기로 고른 것이고, 무응답은 입력 자체가 없는 것이다. "행동하지 않음" 조건은 둘 다 포함한다.
- 능력 사용은 기본 행동과 별개다. 사용 조건(예: "공격 행동")은 이번 턴 너의 기본 행동으로 판정한다. 조건을 만족하지 않으면 사용 횟수는 줄지 않는다.
- 능력 대상은 번호로 지정한다. 대상이 둘인 능력(동기화)은 두 번호를, 끝의 파멸의 추가 타겟도 번호로 준다.
- 능력별 추가 입력: 선제 예측은 "공격 / 방어 / 회피 / 미행동 / 능력" 중에서 (예: "회피, 능력"), 타겟 조작은 "+" 또는 "-".
- 받는 피해 증가/감소는 그 턴에 받는 최종 피해 합계에 한 번 적용된다.
- 이번 게임에는 흔들리는 하늘, 무너져내린 왕관, 심판자가 없다.
- 공개 채팅에서는 번호가 아니라 닉네임으로 표시된다. 자기 번호나 능력을 밝힐지, 숨길지, 거짓말할지는 자유다. 다른 플레이어의 말이 사실이라는 보장은 없다.`
  ];
  return sections.join('\n\n');
}

export function buildIdentityPrompt(nickname: string, number: number, abilityName: string): string {
  return `너의 닉네임은 "${nickname}"이고, 비밀 번호는 ${number}번, 능력은 "${abilityName}"이다.
다른 플레이어의 번호와 능력은 모른다. 매 턴 전체 로그, 공개 채팅, 자기 상태만 볼 수 있다.
승리를 위해 최선의 판단을 하라. 답은 반드시 주어진 도구로 하고, 도구 호출 앞에 설명문을 쓰지 마라. reason은 한 문장, memo는 꼭 필요한 것만 짧게.`;
}

export interface TurnView {
  turn: number;
  alive: number[];
  number: number;
  abilityName: string;
  abilityUses: string;          // "2/3회" 또는 "무제한"
  hp: number;
  maxHp: number;
  defenseGauge: number;
  maxDefenseGauge: number;
  evadeChance: number;
  evadeCount: number;
  statusEffects: string;        // "균열 1 (2턴), ..." 또는 "없음"
  sealedNow: string[];          // 이번 턴 봉인된 것
  fakeDead: boolean;            // 죽은 척으로 탈락 상태
  privateNotes: string[];       // 지난 턴 너에게 일어난 일 (받은 피해, 능력 결과)
  publicLogs: Array<{ turn: number; lines: string[] }>;
  chat: Array<{ turn: number; nickname: string; message: string }>;
  rulesActive: string[];        // 집중 공격 / 데스존 / 극한 등 이번 턴 적용 중인 규칙
}

// 플레이어 페이지의 공식 턴 메시지 형식 + 지난 기록
export function renderTurn(view: TurnView): string {
  const lines: string[] = [];
  lines.push(`=== Turn ${view.turn} ===`);
  lines.push('');
  lines.push(`▶ 생존 플레이어 (${view.alive.length}명): ${view.alive.join(', ')}`);
  lines.push('');
  lines.push(`▶ 번호: ${view.number}`);
  lines.push(`▶ 능력: ${view.abilityName}`);
  lines.push(`남은 사용 횟수: ${view.abilityUses}`);
  lines.push('');
  lines.push(`체력: (${view.hp}/${view.maxHp}) 방어 게이지: (${view.defenseGauge}/${view.maxDefenseGauge})`);
  lines.push(`회피 확률: ${view.evadeChance}% (회피 카운트 ${view.evadeCount})`);
  lines.push(`▶ 상태이상: ${view.statusEffects}`);
  if (view.sealedNow.length > 0) lines.push(`▶ 이번 턴 봉인: ${view.sealedNow.join(', ')}`);
  if (view.fakeDead) lines.push('▶ 너는 죽은 척으로 탈락 상태다. 기본 행동은 할 수 없고, 죽은 척 능력을 다시 사용해 복귀할 수 있다.');
  if (view.rulesActive.length > 0) lines.push(`▶ 적용 중인 규칙: ${view.rulesActive.join(', ')}`);
  lines.push('');
  lines.push('공격 / 방어 / 회피 / 패스');
  lines.push('+ 능력 사용 여부');
  lines.push('==================================================');

  if (view.privateNotes.length > 0) {
    lines.push('');
    lines.push('[지난 턴 너에게 일어난 일]');
    lines.push(...view.privateNotes.map(note => `- ${note}`));
  }

  lines.push('');
  lines.push('[전체 로그 기록]');
  if (view.publicLogs.length === 0) lines.push('(아직 없음)');
  const shown = view.publicLogs.slice(-10);
  if (shown.length < view.publicLogs.length) lines.push(`(Turn ${shown[0].turn} 이전 기록은 생략 — 필요한 것은 메모에 남겨라)`);
  for (const log of shown) {
    lines.push(`Turn ${log.turn}: ${log.lines.length > 0 ? log.lines.join(' / ') : '(기록 없음)'}`);
  }

  lines.push('');
  lines.push('[공개 채팅]');
  const recentChat = view.chat.filter(c => c.turn >= view.turn - 3);
  if (recentChat.length === 0) lines.push('(없음)');
  for (const c of recentChat) lines.push(`Turn ${c.turn} ${c.nickname}: ${c.message}`);

  return lines.join('\n');
}
