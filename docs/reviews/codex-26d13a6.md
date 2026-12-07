<!-- Independent review by Codex (gpt-6-astra), read-only, of commit 26d13a6 (before the v1.1 reconciliation). Original Korean output, kept verbatim. -->

아래 설정 변경은 기본 설정에 대한 덮어쓰기이며, 비율 단일값은 start/end 모두 같은 값입니다.

1. **[P1] 커밋 틱의 VETO가 이전 이동을 취소함.** `src/sim/game.ts:98–106`, `src/bots/index.ts:41`  
   seed=1, badShare=1, decoyShare=0에서 tick=108에만 누르면 충돌 대신 +100점. §9.2는 커밋 먼저 처리하고 창의 끝을 제외함. **수정:** 커밋을 입력보다 먼저 처리하고, 봇도 실제 발행 틱이 `commitTick` 미만인지 검사.

2. **[P1] 연속 정답과 배수 계산이 모두 틀림.** `src/sim/game.ts:110–121`, `test/sim.test.ts:21`  
   seed=1, badShare=1, decoyShare=0에서 세 번 적발하면 300점이어야 하나 400점. badShare=0에서 정상 이동 세 번을 통과시키면 streak/bestStreak가 3이어야 하나 0. **수정:** 적발 전 streak로 배수를 계산하고, 정상 통과에도 streak/bestStreak 증가. 기존 400점 기대값 수정.

3. **[P1] 시각 효과가 후속 이동을 제거함.** `src/sim/game.ts:91–92`, `test/sim.test.ts:38–45`  
   seed=3, badShare=1, decoyShare=0: tick=108 충돌 후 두 번째 공지가 생략됨. §9.5는 회복 중에도 진행하도록 규정. 또한 stallMs=3000이면 오경보 후 다음 한 번을 넘어 추가 공지까지 생략됨. **수정:** 공지 생략 조건에는 `skipNext`만 사용하고 회복 억제를 기대하는 테스트 수정.

4. **[P1] 종료 틱에도 입력·점수를 처리함.** `src/sim/game.ts:90`, `:98–126`  
   seed=1, roundMs=900, badShare=1, decoyShare=0에서 매 틱 누르면 종료 시각인 tick=108에 +100점. §9.7상 해당 커밋은 폐기해야 함. **수정:** 종료 경계를 입력·커밋 처리보다 먼저 검사.

5. **[P2] 허용된 설정에서 bad move가 `observe()`에 한 번도 나타나지 않음.** `src/sim/game.ts:48–54`, `:89–106`  
   seed=1, beatMs=900, leadMs=1, badShare=1, decoyShare=0: 공지 생성과 충돌이 모두 tick=108에서 발생하여 모든 관측의 announcement가 null. **수정:** 양자화 후 관측하고 입력할 시간이 없는 설정을 거부하거나 스케줄에서 보장.

6. **[P2] 정확한 할당량이 없고 decoy 비율의 분모도 틀림.** `src/sim/generator.ts:27–30`, `src/sim/game.ts:54`, `test/generator.property.test.ts:64`  
   badShare=.5, decoyShare=.5이면 모든 good move가 decoy가 됨. 기대값은 good 중 50%. 독립 난수 판정이라 §9.11의 단계별 정확한 할당량도 보장하지 않음. **수정:** 단계별 셔플 백을 사용하고 decoy를 good 안에서 할당. 비율 합계 제한과 전체 이동 기준 테스트 수정.

7. **[P2] 시간 양자화가 명세와 다름.** `src/sim/game.ts:44`, `:89`  
   기본 설정 첫 공지는 tick=24여야 하나 25에서 시작함. 또한 beatMs=900.000000001이면 `ceil` 결과는 109지만 커밋은 108에서 발생. **수정:** 첫 공지는 §9.1의 시작값으로 계산하고 양자화의 `−1e−9` 제거.

8. **[P2] 밸런스 평균 검사가 특정 seed의 연타 승리를 허용함.** `test/balance.test.ts:4–25`  
   `maxMultiplier=1, goodPoints=0, falseAlarmPoints=-1, badShare={start:0,end:.3}`으로 변경하면 200-seed 평균은 careful=929.5, jittery=874.52, never=0, masher=506.44로 **모든 현재 조건을 통과**. 그러나 seed=35는 careful=600, masher=976이며, 총 11개 seed에서 masher 승리. **수정:** 평균 조건에 seed별 careful 대 masher 우위 검사 추가.

9. **[P2] 회피 가능성 테스트가 관측에서 사라진 위험을 놓침.** `test/generator.property.test.ts:16–25`  
   `observe()`가 실제 bad hazard만 숨기도록 바꾸면 `if (bad)`가 실행되지 않아 해당 속성 테스트는 충돌해도 통과함. **수정:** 내부 실제 위험과 관측 위험을 대조하고, 실제 bad마다 탐지·회피를 검증.

10. **[P2] 프레임 테스트가 이벤트 시각→틱 변환을 전혀 검사하지 않음.** `test/fixed-tick.test.ts:12–13`, `:33–49`  
    이미 정수화한 동일 입력을 두 실행에 공급하므로 `floor` 대신 `ceil`을 사용하는 변환 오류를 탐지할 수 없음. 예: `25*TICK_MS−0.1ms`는 tick=24여야 함. **수정:** 실제 변환 함수를 호출하는 타임스탬프 기반 테스트 추가.

11. **[P3] 등급 임계값이 설정에 없고 경계 테스트도 없음.** `src/sim/game.ts:78–80`, `src/sim/config.ts:1–18`  
    임계값 0.4/0.7/0.9가 하드코딩되어 §9.8을 위반함. **수정:** 설정으로 이동하고 각 임계값 직전·일치·직후 및 분모 0을 테스트.

추가할 테스트:

- 공지 시작 전·시작·커밋 직전·커밋 틱 입력과 봇의 경계 입력.
- good/catch 혼합 연속 정답, 배수 경계, 오경보·충돌 초기화.
- 회복 중 정상 진행, 긴 stall에서도 정확히 한 번만 생략.
- 종료 틱의 입력·커밋 폐기와 pending move 제거.
- 첫 공지 시각, 정수 틱 바로 위의 `ceil`, 관측 불가능한 짧은 창.
- 단계별 정확한 bad/decoy 할당량과 실제 위험→관측→회피 대조.
- 위 튜닝의 seed별 연타 비교, jittered 이벤트의 60/144Hz 매핑, 등급 경계.