---
name: app-versioning
description: Use when bumping recipio-app's Expo version, deciding between MAJOR/MINOR/PATCH for an Android or iOS release, preparing an EAS internal-test or store build, or adding version-gated WebView bridge features.
---

# Recipio App 버전 관리 지침

## 1. 버전 형식 (SemVer)

`MAJOR.MINOR.PATCH` 형식을 따른다. 각 자리는 소수점이 아니라 **독립된 정수**다.

- `1.0.9` 다음 `PATCH`는 `1.0.10`이다 (`1.1.0`이 아님).
- 한 자리라도 올리면 그 아래 자리는 `0`으로 초기화한다 (`1.0.10` → `1.1.0`, `1.1.3` → `2.0.0`).
- 스토어 또는 테스트 트랙에 한 번 올린 버전보다 **낮은 버전으로 되돌리지 않는다**.

| 자리 | 언제 올리는가 | `recipio-app` 예시 |
| --- | --- | --- |
| `MAJOR` (`X.0.0`) | 앱 구조·브릿지 호환성이 크게 깨지는 개편, 구버전 대규모 전환 | 대규모 네이티브 아키텍처 교체, 브랜드 전면 개편 |
| `MINOR` (`1.X.0`) | 사용자가 체감하는 새 기능 또는 주요 네이티브 브릿지 추가 | Google Play/App Store 인앱결제 도입, 구독 변경 지원, 네이티브 카메라/편집기 추가, 멀티웹뷰 도입 |
| `PATCH` (`1.0.X`) | 버그 수정, 권한 조정, 설정·아이콘·소규모 브릿지 보완 | 레거시 저장소 권한 수정, 쿠키 복구 보완, 문구·안정성 수정 |

### 같은 버전 재빌드 vs 버전 올리기

- **내부 테스트·심사 반려 수정 (아직 프로덕션 미출시):** 같은 `expo.version`을 유지하고 EAS 원격 빌드 번호만 자동 증가시킨다.
- **프로덕션에 이미 출시한 뒤 수정 배포:** `PATCH`를 올린다.
- **웹 게이트로 구분해야 하는 새 네이티브 기능 포함:** 최소 `PATCH` 이상(사용자 체감 신규 기능이면 `MINOR`) 반드시 올린다.

## 2. 단일 출처(SSOT)와 자동 전파 지점

- **수정할 곳은 `app.json`의 `expo.version` 한 곳뿐이다.**
- `package.json`의 `version`은 앱 표시 버전이나 브릿지 판정에 쓰지 않는다.
- `expo.version`은 아래 두 곳에 런타임으로 자동 반영된다.
  - `src/features/analytics-bridge/lib/collectAppContext.ts` → 웹으로 전달되는 `APP_CONTEXT.appVersion`
  - `src/widgets/main-webview/ui/MainWebView.tsx` → WebView `User-Agent` (`RecipioApp/${Platform.OS}/${appVersion}`)

## 3. 빌드 번호 (`versionCode` / `buildNumber`)

- `eas.json`에 `cli.appVersionSource: "remote"`와 `build.production.autoIncrement: true`가 설정되어 있다.
- 따라서 Android `versionCode`와 iOS `buildNumber`의 실제 최신값은 **로컬 `app.json`이 아니라 EAS 원격 서버**가 관리한다.
- EAS `production` 빌드를 쓸 때 `app.json`의 `versionCode` / `buildNumber`를 수동으로 맞추려다 어긋나지 않게 두고, 스토어 업로드용 최신 번호는 EAS CLI 또는 Play Console / App Store Connect에서 확인한다.

## 4. 웹(`Capstone-frontend`) 버전 게이트 동기화

- 네이티브 기능 추가 시 웹의 최소 버전 게이트(예: `Capstone-frontend/src/shared/config/billing.ts`의 `ANDROID_MIN_BILLING_VERSION`, `ANDROID_MIN_SUBSCRIPTION_CHANGE_VERSION`)와 맞춘다.
- 버전 비교는 반드시 정수 세그먼트 비교(`compareSemver`)를 사용한다. 문자열 비교(`"1.0.10" < "1.0.9"`) 금지.
- 배포 순서는 **`백엔드 → 웹(버전 게이트 포함) → 앱 내부 테스트 / TestFlight → 스토어 심사 · 순차 출시`**를 지킨다. WebView 앱이 운영 웹을 바로 열기 때문에 웹이 먼저 올라가 있어야 한다.

## 5. 커밋 및 EAS 빌드 전 체크

EAS 빌드는 **로컬 워킹트리 상태** 그대로 업로드한다. 빌드·범프 전 반드시 확인한다.

1. `git status --short --branch`로 의도한 브랜치인지, 다른 작업 파일(아이콘, 미완성 브릿지, `.claude/settings.local.json`)이 섞여 있지 않은지 확인한다.
2. 단독 버전 범프 커밋 메시지는 기존 저장소 규칙을 따른다: `chore(release): bump app version to X.Y.Z`
3. 타입체크와 관련 테스트를 통과시킨다 (`npx tsc --noEmit`, `npm test`).
4. `app.json`의 `expo.version`을 올렸다면 웹의 최소 버전 상수와 모순이 없는지 대조한다.
