# 괴담 카지노 (Cloudflare Pages + Pages Functions + D1)

기존 화면과 게임 서버를 유지하고, Pages에서 배포할 수 있도록 연결했습니다.

## GitHub에 올리기
- 이 압축 파일의 내용(`public`, `functions`, `worker.js`, `package.json`, `package-lock.json` 등)을 기존 GitHub 저장소의 최상위에 올립니다.
- **기존 Workers용 `wrangler.jsonc` 파일이 GitHub에 남아 있다면 삭제하세요.** 수정본에는 이 파일이 없습니다. Pages 대시보드에서 기존 DB를 직접 연결합니다.
- `public` 폴더만 올리면 서버가 작동하지 않습니다. `functions` 폴더와 `worker.js`도 반드시 함께 올립니다.

## Cloudflare Pages 설정
기존 Pages 프로젝트 → Settings → Build & deployments (또는 Build)에서 설정합니다.

| 항목 | 값 |
| --- | --- |
| Framework preset | None |
| Build command | 비워 두기 |
| Build output directory | public |
| Root directory | / (저장소 최상위에 파일을 올린 경우) |
| Production branch | 실제 GitHub 브랜치(main 등) |

빌드 의존성 설치 과정에서 Node 버전 오류가 나면 빌드 환경 변수 `NODE_VERSION`을 `22` 이상으로 설정하세요.
Pages 프로젝트에서 기존 GitHub 저장소와 연결된 상태로 새 커밋을 배포합니다.

## 기존 D1 DB 연결
Pages 프로젝트 → Settings → Bindings → Add → D1 database:
- Variable name: `DB` (대문자)
- Database: 이미 생성한 데이터베이스 선택
- Production 환경에 설정합니다. Preview에서도 실행하려면 Preview 환경에도 설정합니다.
- 설정 저장 후 새 배포 또는 Retry deployment를 실행하세요.

SQL 테이블은 첫 API 요청 때 자동 생성됩니다. 기존 DB를 삭제하거나 다시 만들 필요 없습니다.
정적 파일은 Pages가 처리하므로 ASSETS 바인딩을 따로 추가하지 않습니다.

## 마스터 비밀번호
Pages 프로젝트 → Settings → Variables and Secrets에 Secret `MASTER_PASSWORD`를 설정합니다. 마스터 닉네임은 `마스터`입니다.
기존 프로젝트에 MASTER_PASSWORD 또는 PASSWORD_KEY가 있었다면 같은 값을 유지하세요(기존 계정의 암호화된 비밀번호 사본에 영향을 줄 수 있습니다).
신규 프로젝트는 공개하기 전에 강력한 새 마스터 비밀번호를 설정하세요. 원본 서버에는 미설정 시 0000으로 동작하는 기본값이 있습니다.
비밀번호를 GitHub 소스에 넣지 마세요.

## 확인
1. Pages 주소의 / 에서 로그인 화면이 열리는지 확인합니다.
2. 같은 주소 뒤에 /api/game 을 붙여 접속합니다. 정상적인 초기 응답 예시는 {"ok":true,"closed":false} 입니다.
3. 로그인 및 가입 승인 기능을 확인합니다.
4. /api/game 이 500이면 D1 바인딩 DB와 Pages Functions 로그를 확인합니다. API 경로에서 HTML이나 404가 나오면 functions/api/game.js와 public/_routes.json이 배포됐는지 확인합니다.

## 로컬 개발 (선택)
`npm ci` 후 `npm run dev`로 실행합니다. 로컬 D1은 실제 운영 DB와 분리됩니다.
로컬 비밀번호는 .dev.vars에 설정하고 GitHub에는 올리지 마세요.
