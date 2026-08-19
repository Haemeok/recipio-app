# 구형 Android 이미지 저장 권한 수직 슬라이스

## 용어

- 사진 저장: `saveImage`
- 구형 Android: `legacyAndroid` (API 32 이하)
- 쓰기 권한: `writePermission`
- 저장 실패: `PHOTO_SAVE_FAILED`

## 비범위

- Android API 33 이상의 미디어 읽기 권한
- iOS 사진 권한
- 공유 시트 동작

## 슬라이스: 구형 Android에서 사진 저장

- 구형 Android에서 쓰기 권한이 허용되면 사진 저장이 완료됩니다.
- 구형 Android에서 쓰기 권한이 거부되면 사진을 저장하지 않고 `PHOTO_SAVE_FAILED`를 반환합니다.
- Android API 33 이상과 iOS에서는 쓰기 권한을 새로 요청하지 않습니다.
