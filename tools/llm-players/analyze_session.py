"""세션 하위 에이전트 대전(session.ts report) 결과 분석: 성향별 성적, 행동 분포, 보복률.
실행: python3 tools/llm-players/analyze_session.py <세션 폴더>
"""
import collections
import glob
import json
import re
import statistics
import sys

paths = sorted(glob.glob(f"{sys.argv[1]}/game-*/game-*.json"))
games = [json.load(open(p)) for p in paths]
print(f"games: {len(games)}  (규칙 변형: {', '.join(sorted({v for g in games for v in g['config']['variants']}))})")
for g in games:
    print(f"  게임 {g['game']}: {g['turns']}턴, 우승 {g['winner'] or '없음'}{'' if g['finished'] else ' (진행 중)'}")

ranks = collections.defaultdict(list)
wins = collections.Counter()
acts = collections.defaultdict(collections.Counter)
ability = collections.defaultdict(lambda: [0, 0])
for g in games:
    persona = {p['nickname']: p['persona'] for p in g['players']}
    for p in g['players']:
        ranks[p['persona']].append(p['rank'])
        wins[p['persona']] += p['won']
    for t in g['record']:
        for d in t['decisions']:
            k = persona[d['nickname']]
            x = d['decision']
            acts[k][x['action'] if x else 'NULL'] += 1
            if x:
                ability[k][0] += 1
                ability[k][1] += 1 if x.get('use_ability') else 0

print('\n성향별 성적 (순위 점수 0 = 첫 탈락, 1 = 우승)')
for k in sorted(ranks, key=lambda k: -statistics.mean(ranks[k])):
    total = sum(acts[k].values()) or 1
    dist = ' '.join(f"{a} {100 * v / total:.0f}%" for a, v in acts[k].most_common())
    print(f"  {k}: n={len(ranks[k])} 평균 {statistics.mean(ranks[k]):.2f} 우승 {wins[k]} | {dist} | 능력 {100 * ability[k][1] / max(1, ability[k][0]):.0f}%")

# 보복: 공격한 플레이어가 다음 턴에 공격받는 비율 (GM 기준, 실제 결정으로 계산)
after = {'attack': [0, 0], 'no_attack': [0, 0]}
for g in games:
    rec = g['record']
    for i in range(len(rec) - 1):
        now, nxt = rec[i], rec[i + 1]
        targeted_next = collections.Counter()
        for d in nxt['decisions']:
            x = d['decision']
            if x and x['action'] == 'ATTACK':
                targeted_next[x.get('target')] += 1
        alive_next = {d['nickname'] for d in nxt['decisions']}
        number_next = {d['nickname']: d['number'] for d in nxt['decisions']}
        for d in now['decisions']:
            if d['nickname'] not in alive_next:
                continue
            x = d['decision']
            key = 'attack' if x and x['action'] == 'ATTACK' else 'no_attack'
            after[key][1] += 1
            after[key][0] += 1 if targeted_next[number_next[d['nickname']]] > 0 else 0
print('\n다음 턴 피격률')
for k, (hit, n) in after.items():
    print(f"  {'공격 후' if k == 'attack' else '공격 안 한 후'}: {hit}/{n} = {100 * hit / max(1, n):.0f}%")

# 동시 탈락
for g in games:
    deaths = collections.Counter(p['deathTurn'] for p in g['players'] if p['deathTurn'] is not None)
    multi = {t: c for t, c in deaths.items() if c > 1}
    if multi:
        print(f"게임 {g['game']} 동시 탈락: " + ', '.join(f"{t}턴 {c}명" for t, c in sorted(multi.items())))
