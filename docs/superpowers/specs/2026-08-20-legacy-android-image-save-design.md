# 구형 Android 이미지 저장 권한 설계

## 문제

월간 요리 기록 이미지 요청은 WebView에서 앱 브릿지까지 정상 도착하지만, Android 12 이하에서는 `expo-media-library`가 요구하는 쓰기 권한을 요청하지 않아 갤러리 저장이 실패합니다.

## 설계

`saveImage` 처리에서 Android API 32 이하일 때만 사진 보관함의 write-only 권한을 요청합니다. 권한이 허용되면 기존 네이티브 캡처와 `saveToLibraryAsync`를 그대로 실행하고, 거부되면 기존 `PHOTO_SAVE_FAILED` 결과를 웹에 전달합니다. Android API 33 이상과 iOS의 실행 경로는 변경하지 않습니다.

## Acceptance Criteria

- Android API 32 이하에서 사용자가 저장을 누르면 앱이 쓰기 권한을 확인한 뒤 허용된 경우 사진 앱에 이미지를 저장합니다.
- Android API 32 이하에서 사용자가 권한을 거부하면 앱은 저장하지 않고 실패 결과를 웹에 전달합니다.
- Android API 33 이상과 iOS에서는 새 권한 요청 없이 기존 저장 경로를 유지합니다.

## 비범위

- Android 전용 MediaStore 네이티브 모듈 구현
- 웹 브릿지 메시지 계약 또는 사용자 문구 변경
- iOS 권한 및 저장 로직 변경
