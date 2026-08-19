# Legacy Android Image Save Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Android API 32 이하에서 월간 공유 이미지를 사진 앱에 저장할 수 있게 합니다.

**Architecture:** 이미지 저장 브릿지 핸들러가 플랫폼과 API 버전을 확인하고 구형 Android에서만 `expo-media-library` write-only 권한을 요청합니다. 기존 캡처, 저장, 결과 메시지 계약은 유지합니다.

**Tech Stack:** React Native, Expo SDK 54, expo-media-library, Jest

---

### Task 1: 구형 Android 사진 저장 권한

**Files:**

- Modify: `src/features/bridge/model/handlers/imageActionHandler.ts`
- Test: `src/features/bridge/model/handlers/__tests__/imageActionHandler.test.ts`

- [ ] **Step 1: T-01, T-02, T-03, T-04 테스트 작성**

  API 29 권한 허용·거부, API 33 및 iOS 무요청 시나리오를 브릿지 핸들러 테스트에 추가합니다.

- [ ] **Step 2: 테스트 실패 확인**

  Run: `npm test -- --runInBand src/features/bridge/model/handlers/__tests__/imageActionHandler.test.ts`

  Expected: API 29에서 `requestPermissionsAsync(true, [])` 호출이 없어 실패합니다.

- [ ] **Step 3: 최소 구현**

  `saveImage` 실행 전에 Android API 32 이하에서만 write-only 권한을 요청하고, 거부 시 `PHOTO_SAVE_FAILED`를 반환합니다.

- [ ] **Step 4: 검증**

  Run: `npm test -- --runInBand src/features/bridge/model/handlers/__tests__/imageActionHandler.test.ts`

  Expected: PASS

  Run: `npx tsc --noEmit`

  Expected: exit 0
