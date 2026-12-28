# 괴담 카지노 (Cloudflare Workers + D1)

슬롯머신 · 블랙잭 · 룰렛 · 러시안 룰렛(딜러/유저) · 야추(1인/2인) · 루미큐브

## 배포 방법
1. D1 데이터베이스 만들기: `npx wrangler d1 create casino-db`
2. 출력된 `database_id`를 `wrangler.jsonc`의 `d1_databases[0].database_id`에 붙여넣기
3. 마스터 비밀번호 설정 (기본값 0000, 꼭 바꾸세요):
   `npx wrangler secret put MASTER_PASSWORD` (또는 대시보드 Settings > Variables)
4. 배포: `npx wrangler deploy`
   - GitHub 연동: 이 폴더를 저장소에 올리고 Cloudflare 대시보드 > Workers & Pages > Create > Import a repository (Workers Builds)
5. 테이블은 첫 요청 때 자동 생성됩니다.

## 로컬 실행
`npm install && npx wrangler dev --local --var MASTER_PASSWORD:0000`

## 사용법
- 가입은 승인제: 닉네임 `마스터` + 마스터 비밀번호로 들어가 "가입 요청"에서 승인합니다.
- 시작 칩은 `worker.js`의 `START_CHIPS` (기본 1000), 베팅 상한은 `MAX_BET` (200).
- 출석 보너스: 10·20·30·40·50·60·70·80·90·150칩, 하루라도 거르면 1일차로 리셋, 기준은 한국시간 0시.
