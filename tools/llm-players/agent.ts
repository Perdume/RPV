// Claude API로 움직이는 가상 플레이어
import Anthropic from '@anthropic-ai/sdk';

export const MODELS = {
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5'
} as const;
export type ModelKey = keyof typeof MODELS;

// 100만 토큰당 USD (platform.claude.com/docs/en/about-claude/pricing, Haiku는 프롬프트 10만 토큰 이하 기준)
const PRICES: Record<string, { input: number; output: number; cacheWrite: number; cacheRead: number }> = {
  [MODELS.sonnet]: { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  [MODELS.haiku]: { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 }
};

export interface ActDecision {
  action: 'ATTACK' | 'DEFEND' | 'EVADE' | 'PASS';
  target?: number;
  use_ability: boolean;
  ability_targets?: number[];
  ability_input?: string;
  reason: string;
  memo?: string;
}

export interface EarlyProtectionDecision {
  choice: 'heal' | 'replace';
  ability?: 'risingAshes' | 'annihilation' | 'playingDead';
  reason: string;
}

export interface Usage {
  calls: number;
  failures: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  usd: number;
}

const TOOLS: Anthropic.Tool[] = [
  {
    name: 'say',
    description: '공개 채팅에 한마디 한다. 모든 플레이어가 닉네임과 함께 본다. 할 말이 없으면 빈 문자열.',
    input_schema: {
      type: 'object',
      properties: { message: { type: 'string', description: '200자 이내. 거짓말, 동맹 제안, 위협, 침묵 모두 가능.' } },
      required: ['message']
    }
  },
  {
    name: 'act',
    description: '이번 턴 기본 행동과 능력 사용을 제출한다.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['ATTACK', 'DEFEND', 'EVADE', 'PASS'], description: 'PASS = 미행동' },
        target: { type: 'integer', description: 'ATTACK일 때 공격할 번호 (자신 제외 생존자)' },
        use_ability: { type: 'boolean' },
        ability_targets: { type: 'array', items: { type: 'integer' }, description: '능력 대상 번호들' },
        ability_input: { type: 'string', description: '능력 추가 입력 (선제 예측: 공격/방어/회피/미행동/능력, 타겟 조작: + 또는 -)' },
        reason: { type: 'string', description: '이 선택의 이유, 한두 문장 (비공개)' },
        memo: { type: 'string', description: '다음 턴의 너에게 남길 비공개 메모 (의심 가는 번호, 계획 등). 300자 이내' }
      },
      required: ['action', 'use_ability', 'reason']
    }
  },
  {
    name: 'early_protection',
    description: '초반 보호 선택지 중 하나를 고른다.',
    input_schema: {
      type: 'object',
      properties: {
        choice: { type: 'string', enum: ['heal', 'replace'], description: 'heal = 체력 5까지 회복 + 다음 턴 운명 교차, replace = 특수형 능력으로 교체' },
        ability: { type: 'string', enum: ['risingAshes', 'annihilation', 'playingDead'], description: 'replace일 때: 다시 불타는 잿더미 / 소멸 / 죽은 척' },
        reason: { type: 'string' }
      },
      required: ['choice', 'reason']
    }
  }
];

// 동시 호출 수 제한
export class Semaphore {
  private queue: Array<() => void> = [];
  private active = 0;
  constructor(private readonly limit: number) {}
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>(resolve => this.queue.push(resolve));
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

export class LlmClient {
  private client = new Anthropic({ maxRetries: 6 });
  readonly usage = new Map<string, Usage>();
  spent = 0;            // 누적 비용 (USD)
  budget = Infinity;    // 이 금액에 닿으면 새 호출을 하지 않음

  constructor(private readonly semaphore: Semaphore) {}

  get exhausted(): boolean {
    return this.spent >= this.budget;
  }

  private record(model: string, response: Anthropic.Message | null): void {
    const u = this.usage.get(model) ?? { calls: 0, failures: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 };
    u.calls++;
    if (!response) u.failures++;
    else {
      u.input += response.usage.input_tokens;
      u.output += response.usage.output_tokens;
      u.cacheRead += response.usage.cache_read_input_tokens ?? 0;
      u.cacheWrite += response.usage.cache_creation_input_tokens ?? 0;
      const price = PRICES[model];
      if (price) {
        const cost = (response.usage.input_tokens * price.input + response.usage.output_tokens * price.output
          + (response.usage.cache_creation_input_tokens ?? 0) * price.cacheWrite
          + (response.usage.cache_read_input_tokens ?? 0) * price.cacheRead) / 1_000_000;
        u.usd += cost;
        this.spent += cost;
      }
    }
    this.usage.set(model, u);
  }

  // 지정한 도구를 반드시 호출하게 해서 입력만 돌려받음. 실패하면 null.
  async callTool<T>(model: string, rules: string, identity: string, content: string, tool: 'say' | 'act' | 'early_protection', maxTokens = 600): Promise<T | null> {
    return this.semaphore.run(async () => {
      if (this.exhausted) return null;
      try {
        // 일부 모델은 도구 강제 지정(tool_choice: tool)을 지원하지 않아 auto로 요청하고, 안 부르면 한 번 더 요청
        let prompt = `${content}\n\n반드시 ${tool} 도구를 호출해서 답하라.`;
        for (let attempt = 0; attempt < 2; attempt++) {
          const response = await this.client.messages.create({
            model,
            max_tokens: maxTokens,
            system: [
              { type: 'text', text: rules, cache_control: { type: 'ephemeral' } },
              { type: 'text', text: identity }
            ],
            tools: TOOLS,
            tool_choice: { type: 'auto' },
            messages: [{ role: 'user', content: prompt }]
          });
          this.record(model, response);
          const block = response.content.find((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === tool);
          if (block) return block.input as T;
          prompt = `${content}\n\n텍스트로 답하지 말고 ${tool} 도구만 호출하라.`;
        }
        return null;
      } catch (error) {
        this.record(model, null);
        process.stderr.write(`[api] ${model} ${tool} 실패: ${(error as Error).message}\n`);
        return null;
      }
    });
  }
}
