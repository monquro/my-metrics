# 지표 사전 — 숏폼 SNS

브랜드 2개(A · B)의 인스타그램(IG)·틱톡(TT) 계정 4개, 2024~2025년 24개월치 게시물 데이터와 콘텐츠 속성 · 캠페인 · 광고비 · 팔로워 · 오디언스 데이터를 씁니다. 데이터는 포트폴리오용 **합성 데이터**입니다.

> **가상 데이터, 일부 패턴은 일부러 넣음.** 훅 유형 · 영상 길이 · 행동 유도 문구 · 캠페인과 조회의 관계는 데이터를 만들 때 심은 패턴입니다. 실제 숏폼 성과에 대한 발견이 아닙니다. 이 저장소가 보여 주려는 것은 «어떤 기준으로 비교하기로 정했나»입니다.

지표마다 **정의서 한 장**이 있고, 카드와 대시보드는 정의서대로만 값을 계산합니다.
정의서(`metrics/` 폴더의 JSON)를 고치거나 새로 넣으면 코드를 고치지 않아도 카드가 바뀝니다.

## 돌려보기 · 올리기

```
python3 -m http.server 8000
```

처음 열 때 데이터 엔진(DuckDB-WASM)을 jsdelivr 에서 받습니다. 테이블은 SQL에 나올 때 그 테이블만 받습니다.
올릴 때는 이 폴더를 GitHub 저장소로 만들고 Vercel → Import → Application Preset: Other → Deploy. 서버 함수도 API 키도 없습니다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `metrics/*.json` | ★ **정의서** — 여섯 요소(분자 · 분모 · 기간 · 거르기 · 제외 · 최소 표본), 계산 SQL, 출처(계보), 버린 정의와 이유. **사람이 정한다** |
| `metrics/index.json` | 카드로 보여 줄 정의서 파일 이름 목록. 정의서를 새로 만들면 여기에도 한 줄 더한다 |
| `dashboard.json` | «대시보드» 탭 구성. `top`(맨 위 숫자)과 `panels`(패널 하나 = 질문 하나: 제목 · 질문 · 그리는 방식 `view` · 지표 id)만 적는다. SQL은 없다 |
| `app.js` · `index.html` · `style.css` | 화면. 지표 이름도 «무엇을 셀지»도 들어 있지 않다 |
| `data/*.parquet` · `schema.json` | 데이터 8개 테이블과 테이블 설명 (`tools/csv_to_parquet.py`로 다시 만든다) |
| `docs/데이터_사전.md` | 컬럼 뜻과 숫자를 읽을 때 알아야 하는 회사 규칙 |
| `erd.html` | 테이블 관계도 |
| `tools/duckdb_mcp.py` · `.mcp.json` | Claude Code가 이 폴더의 데이터에 직접 SQL을 돌리는 연결 (읽기 전용) |
| `tools/check_metrics.py` | 정의서를 파이썬으로 다시 계산해 화면의 숫자와 맞춰 본다 (배포 제외) |
| `tools/csv_to_parquet.py` · `tools/build_db.py` | 원본 CSV → parquet · schema.json, parquet → SQLite 연습 파일 (배포 제외) |

## 데이터

| 테이블 | 한 행 | 행 수 |
|---|---|---:|
| `accounts` | 계정 1개 (A_IG · A_TT · B_IG · B_TT) | 4 |
| `posts` | 게시물 1개. 게시 후 30일째에 내려받은 누적 숫자 | 4,098 |
| `account_monthly` | 계정 1개의 한 달. 분석 도구 화면 값 | 95 |
| `content_attributes` | 게시물 1개의 속성 태그 (훅 · 출연자 · 소리 · 길이 · 행동 유도 · 캠페인) | 4,076 |
| `campaigns` | 캠페인 1건 | 22 |
| `ad_spend` | 광고 1건. 게시물 하나에 여러 건일 수 있음 | 622 |
| `followers_daily` | 계정 1개의 하루 팔로워 수 | 2,910 |
| `audience_monthly` | 계정 · 달 · 구분(국가 · 연령) · 구간별 팔로워 비율 | 912 |

- `posts`와 `account_monthly`는 `account_id` + 게시한 달로 잇습니다.
- `content_attributes` · `ad_spend`는 `post_id`로, `campaigns`는 `content_attributes.campaign_id`로 잇습니다.
- 지표는 `posts`로 셉니다. `account_monthly`는 화면 값이라 게시물 합과 다를 수 있습니다.
- IG와 TT 조회는 세는 방식이 같은지 확인되지 않아 더하지 않습니다.
- TT `saves`는 2025-07부터 값이 있고 그 전(2024년 전체 포함)은 비어 있습니다. TT 저장 관련 값은 2025-07 이후만 셉니다.
- 게시물 숫자는 게시 후 30일째 숫자만 지표에 씁니다. 2024-01~06 게시물은 게시 후 7일째에 받은 숫자이고, 2025-12 게시물은 아직 30일이 안 됐습니다. 그래서 대시보드 기본 기준월은 2025-11이고, 비교가 안 되는 달은 «비교 불가 — 이유»로 보여 줍니다.

## 정의서 한 장의 모양

```json
{
  "id": "ig_save_share_rate",
  "name": "IG 저장·공유율",
  "purpose": "무엇을 재려는지 한 문장",
  "kind": "base",
  "unit": "%",
  "scale": 100,
  "elements": {
    "numerator": "그달 IG 게시물의 저장 + 공유 합",
    "denominator": "그달 IG 게시물의 조회(views) 합",
    "period": "월 단위. 기준은 게시한 달(posted_date)",
    "filter": "IG 계정(A_IG · B_IG)만",
    "exclusion": "광고비를 쓴 게시물(boosted = Y). 같은 post_id가 두 번 있으면 한 번만 센다",
    "min_sample": { "value": 10000, "reason": "조회가 너무 적은 달은 %가 크게 흔들린다" }
  },
  "sql": "WITH p AS (SELECT …, ROW_NUMBER() OVER (PARTITION BY post_id) AS rn FROM posts) SELECT SUM(saves + shares) AS numerator, SUM(views) AS denominator FROM p WHERE rn = 1 AND … BETWEEN DATE '{month_start}' AND DATE '{month_end}'",
  "sources": ["posts.post_id", "posts.saves", "posts.shares", "posts.views"],
  "rejected": [ { "name": "버린 정의", "sql": "…", "reason": "버린 이유" } ],
  "unanswerable": "이 지표로 답할 수 없는 것"
}
```

- SQL은 `numerator` 열(비율이면 `denominator` 열도)을 돌려줍니다. `{month}` · `{month_start}` · `{month_end}`는 화면의 기준월로 바뀝니다. `note` 열에 이유를 돌려주면 그달 값은 표시하지 않고 이유를 보여 줍니다.
- 비율 지표는 `numerator ÷ denominator × scale`로 계산하고, `min_sample` 미만이면 값을 표시하지 않습니다(`"action": "fade"`면 흐리게).
- `"shape": "series"`인 정의서는 SQL 한 번으로 모든 달 · 모든 묶음을 냅니다. 돌려주는 열은 `month` · `grp`(묶음, 예: 계정) · `numerator` · `denominator` · `n`(표본 수) · `note` · `flag`(값은 두고 따로 표시할 이유)입니다. `yoy`(`"pct"` 증감률 · `"pp"` %p 차이), `counts`(제외 규칙으로 뺀 행 수), `caveat`, `must_not_say`(이 답으로 말하면 안 되는 것)를 더 적을 수 있습니다.
- `"kind": "derived"`는 다른 지표를 가져다 씁니다: `"inputs": {"a": "ig_save_share_rate", "b": "ig_interaction_rate"}`, `"formula": "a / b"`.
- 요소가 비어 있으면 카드에 **정의 미완성**이 뜨고, 어느 요소가 비었는지 알려 줍니다.

## 지키는 것

- **읽기만 합니다.** SELECT · WITH로 시작하는 한 문장만 실행합니다. 정의서에 바꾸는 명령이 들어 있으면 그 카드만 «계산 오류»가 됩니다.
- 모든 숫자 옆에 SQL이 있습니다(카드의 «SQL 보기»).
- 계산은 브라우저 안에서만 합니다. 데이터는 밖으로 나가지 않습니다.

## 대시보드 — 패널 하나 = 질문 하나

| 패널 | 답하는 질문 | 정의서 id |
|---|---|---|
| 맨 위 | 이번 달 IG 반응은? | `ig_interaction_rate` · `ig_save_share_rate` |
| ① 계정별 전년 동월 대비 | 계정마다 이번 달이 작년 같은 달보다 나아졌나? | `views_per_post_by_account` · `save_share_rate_by_account` |
| ② 콘텐츠 속성별 성과 | 어떤 훅 · 영상 길이 · 사람 등장이 평소보다 조회가 잘 나오나? | `views_index_by_hook` · `views_index_by_length` · `views_index_by_person` |
| ③ 캠페인 기간 vs 평소 | 캠페인 게시물은 같은 계정 · 같은 달 평소 게시물의 몇 배였나? | `campaign_lift` |
| ④ 광고 vs 오가닉 | 광고 붙인 글의 반응률은 어떻게 다르고, 노출 1,000회에 얼마 썼나? | `ad_organic_interaction_rate` · `ad_cpm` |
| ⑤ 게시 수 vs 팔로워 증가 | 많이 올린 달에 팔로워도 많이 늘었나? | `posts_count_by_account` · `follower_net_gain` · `posts_follower_corr` |
| ⑥ 오디언스 국가 · 연령 | 팔로워의 국가 · 연령이 1년 사이에 바뀌었나? | `overseas_share` · `age_18_34_share` · `age_45_plus_share` |

정의서마다 «제외» 칸에 무엇을 왜 거르는지 적었습니다. 공통으로는 같은 post_id는 한 번만, 광고 글(boosted = Y)은 빼고(④는 따로 비교), 게시 후 30일째 숫자만 씁니다. 패널별로 거르는 것(영어 훅 이름 합치기, 밀리초 길이 바꾸기, 같은 캠페인 합치기, 상시 이벤트 빼기, 달러 광고비 환산, 연령 구간 맞추기 등)은 각 정의서와 패널 아래 «이 패널의 기간 · 제외»에 있습니다.
