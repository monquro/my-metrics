---
name: my-sns-data
description: 이 폴더의 SNS 데이터(posts, account_monthly, content_attributes, campaigns, ad_spend, followers_daily, audience_monthly)를 다루는 법. IG·TT 게시물 숫자, 인터랙션율, 저장·공유율, 게시물당 조회, 계정 월간 숫자, 콘텐츠 속성·캠페인·광고비·팔로워·오디언스를 묻거나 세야 할 때 먼저 읽는다.
---

# SNS 데이터 안내

## 기간

2024-01 ~ 2025-12 (24개월). 2025년 행은 처음 받은 그대로이고, 2024년 행과 아래 새 표 5개는 2026-11-28에 덧붙였다. 2024년 게시물의 `post_id`는 `P1`로 시작한다.

## 표 여덟 개

| 표 | 한 행 | 값의 성격 |
|---|---|---|
| `accounts` | 계정 1개 | A_IG · A_TT · B_IG · B_TT |
| `posts` | 게시물 1개 | 게시 후 30일째에 내려받은 누적 숫자 |
| `account_monthly` | 계정 1개 × 한 달 | 분석 도구 화면에 보이는 값 |
| `content_attributes` | 게시물 1개의 속성 태그 | 콘텐츠팀이 태그 시트에 적은 값 |
| `campaigns` | 캠페인 1건 | 캠페인 일정표 |
| `ad_spend` | 광고 1건 | 광고 관리 도구 내역. 게시물 하나에 광고가 여러 건일 수 있다 |
| `followers_daily` | 계정 1개 × 하루 | 매일 아침 모은 팔로워 수 |
| `audience_monthly` | 계정 × 한 달 × 구분 × 구간 | 분석 도구 월간 오디언스 화면 값 |

- `posts` 열: post_id, account_id, posted_date, format, category, boosted, views, reach, likes, comments, shares, saves, recorded_date
- `account_monthly` 열: account_id, month, followers_end, posts_count, views_total, interactions_total
- `content_attributes` 열: post_id, hook_type, has_person, audio, duration_sec, cta, campaign_id
- `campaigns` 열: campaign_id, brand, campaign_name, campaign_type, start_date, end_date, planned_budget
- `ad_spend` 열: ad_id, post_id, objective, start_date, end_date, spend, currency, paid_impressions, paid_reach
- `followers_daily` 열: account_id, date, followers
- `audience_monthly` 열: account_id, month, dimension(country · age), bucket, share_pct

**새 표 5개와 2024년 행은 아직 점검(3·5단계처럼 이상한 곳 찾기)을 안 했다.** 새 표로 숫자를 세기 전에 행 수 · 중복 · 빈 값 · 값 목록 · 단위부터 본다. 찾은 것은 이 파일 «신입이 자주 하는 실수»에 더한다.

## 식별자와 잇는 법

- 계정은 `account_id`, 게시물은 `post_id`.
- `posts`와 `account_monthly`는 `account_id` + 게시한 달로 잇는다. `posts.posted_date`의 연월을 `account_monthly.month`와 맞춘다.
- `posts` ↔ `content_attributes` · `ad_spend`는 `post_id`로 잇는다. `posts.post_id`에는 중복이 있으니 먼저 한 번만 남긴다.
- `content_attributes.campaign_id` ↔ `campaigns.campaign_id`.
- `followers_daily` · `audience_monthly`는 `account_id`로 `accounts`와 잇는다.

## 자주 묻는 지표

- **IG 인터랙션율**: 정의서 `metrics/IG_인터랙션율.json` (id `ig_interaction_rate`)
- **IG 저장·공유율**: 정의서 `metrics/IG_저장공유율.json` (id `ig_save_share_rate`)
- **게시물당 조회**: 아직 정의서가 없다. 세기 전에 정해야 할 가정(어느 계정, 어느 달 기준, 광고 게시물 제외 여부, 합계÷게시물 수인지 게시물별 평균인지)을 사용자에게 먼저 묻는다.

인터랙션율·저장·공유율을 세 달라는 요청이면, 세기 전에 해당 정의서를 읽고 그 정의대로 센다. 답의 첫 줄에 따른 정의서 id를 적는다. `metrics/`에 정의서가 없는 지표는 세지 말고 가정부터 묻는다.

## 항상 거를 것

- 광고비를 쓴 게시물: `boosted = 'Y'`는 뺀다.
- 중복 `post_id`: 한 번만 센다. `ROW_NUMBER() OVER (PARTITION BY post_id)`로 `rn = 1`만 쓴다.

## 신입이 자주 하는 실수

1. **IG와 TT 조회를 더한다.** 두 곳의 조회는 세는 방식이 다를 수 있다. 합치지 말고 따로 보고한다.
2. **TT 저장이 늘 있다고 본다.** TT `saves`는 2025-07부터 값이 있고, 2025-01~06은 비어 있다. TT 저장·공유율과 TT 저장을 넣은 인터랙션은 2025-07 이후 달만 센다. 1~6월과 비교하지 않는다. 정의서에 "TT는 저장이 없다"고 적힌 곳이 있어도 실제 데이터를 따른다.
3. **`posts` 합과 `account_monthly` 화면 값을 같은 숫자로 본다.** 어긋날 수 있다. 화면 값은 어떤 게시물이 들어갔는지 몰라 광고 게시물·중복을 가려낼 수 없으므로, 지표는 `posts`로 센다.
4. **12월 게시물을 다 자란 숫자로 읽는다.** 게시 후 30일이 안 지난 게시물은 숫자가 아직 자라는 중이다. "아직 덜 자랐다"고 함께 적는다.

## 답할 때

- 계정(`A_IG`, `B_IG` 등)과 기준월을 함께 적는다.
- 지표가 답하지 못하는 것은 정의서의 `unanswerable`을 따른다. 예: 저장·공유가 팔로워나 방문으로 이어졌는지는 모른다.
