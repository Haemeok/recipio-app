import * as FileSystem from "expo-file-system/legacy";
import { ImageManipulator } from "expo-image-manipulator";
import * as MediaLibrary from "expo-media-library";
import * as Sharing from "expo-sharing";
import { Platform, type View } from "react-native";
import { captureRef, releaseCapture } from "react-native-view-shot";

import type {
  BridgeMessage,
  ImageActionPayload,
  ImageActionResultPayload,
} from "@/shared/types";

import { imageActionHandler } from "../imageActionHandler";
import type { HandlerContext } from "../types";

jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  EncodingType: { Base64: "base64" },
  writeAsStringAsync: jest.fn(),
  copyAsync: jest.fn(),
  deleteAsync: jest.fn(),
}));

const mockCrop = jest.fn();
const mockResize = jest.fn();
const mockSaveAsync = jest.fn();
const mockRenderAsync = jest.fn();
const mockManipulatorContext = {
  crop: mockCrop,
  resize: mockResize,
  renderAsync: mockRenderAsync,
};

jest.mock("expo-image-manipulator", () => ({
  ImageManipulator: {
    manipulate: jest.fn(() => mockManipulatorContext),
  },
  SaveFormat: { PNG: "png" },
}));

jest.mock("expo-media-library", () => ({
  PermissionStatus: { GRANTED: "granted", DENIED: "denied" },
  requestPermissionsAsync: jest.fn(),
  saveToLibraryAsync: jest.fn(),
}));

jest.mock("expo-sharing", () => ({
  isAvailableAsync: jest.fn(),
  shareAsync: jest.fn(),
}));

jest.mock("react-native-view-shot", () => ({
  captureRef: jest.fn(),
  releaseCapture: jest.fn(),
}));

const sendToWebView = jest.fn();
const context: HandlerContext = {
  webViewRef: { current: null },
  captureTargetRef: { current: null },
  sendToWebView,
};

const createMessage = (
  action: ImageActionPayload["action"]
): BridgeMessage<ImageActionPayload> => ({
  type: "IMAGE_ACTION",
  payload: {
    v: 1,
    actionId: "action-1",
    action,
    fileName: "recipio-cooking-record-2026-08.png",
    mimeType: "image/png",
    base64: "iVBORw0KGgoAAA",
  },
});

const createNativeCaptureMessage = (
  action: ImageActionPayload["action"]
): BridgeMessage<ImageActionPayload> =>
  JSON.parse(
    JSON.stringify({
      type: "IMAGE_ACTION",
      payload: {
        v: 2,
        actionId: "action-2",
        action,
        fileName: "recipio-cooking-record-2026-08.png",
        mimeType: "image/png",
        capture: {
          viewport: { width: 390, height: 700 },
          rect: { x: 45, y: 120, width: 300, height: 300 },
        },
      },
    })
  );

const setPlatform = (os: "android" | "ios", version: number | string) => {
  Object.defineProperty(Platform, "OS", { configurable: true, value: os });
  Object.defineProperty(Platform, "Version", {
    configurable: true,
    value: version,
  });
};

const expectResult = (
  status: ImageActionResultPayload["status"],
  errorCode?: ImageActionResultPayload["errorCode"]
) => {
  expect(sendToWebView).toHaveBeenCalledWith("IMAGE_ACTION_RESULT", {
    v: 1,
    actionId: "action-1",
    action: expect.any(String),
    status,
    ...(errorCode ? { errorCode } : {}),
  });
};

describe("imageActionHandler", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setPlatform("android", 29);
    jest.mocked(FileSystem.writeAsStringAsync).mockResolvedValue();
    jest.mocked(FileSystem.copyAsync).mockResolvedValue();
    jest.mocked(FileSystem.deleteAsync).mockResolvedValue();
    jest.mocked(MediaLibrary.requestPermissionsAsync).mockResolvedValue({
      status: MediaLibrary.PermissionStatus.GRANTED,
      granted: true,
      canAskAgain: true,
      expires: "never",
    });
    jest.mocked(MediaLibrary.saveToLibraryAsync).mockResolvedValue();
    jest.mocked(Sharing.isAvailableAsync).mockResolvedValue(true);
    jest.mocked(Sharing.shareAsync).mockResolvedValue();
    jest.mocked(captureRef).mockResolvedValue("file:///cache/webview.png");
    mockCrop.mockReturnValue(mockManipulatorContext);
    mockResize.mockReturnValue(mockManipulatorContext);
    mockRenderAsync.mockReset();
    mockRenderAsync
      .mockResolvedValueOnce({ width: 3510, height: 6300 })
      .mockResolvedValueOnce({ saveAsync: mockSaveAsync });
    mockSaveAsync.mockResolvedValue({
      uri: "file:///cache/cropped.png",
      width: 1080,
      height: 1080,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("saveImage 요청을 받은 즉시 accepted를 보내고 PNG를 사진 앱에 저장합니다", async () => {
    await imageActionHandler.handle(createMessage("saveImage"), context);

    expect(sendToWebView.mock.calls[0][1]).toMatchObject({
      actionId: "action-1",
      action: "saveImage",
      status: "accepted",
    });
    expect(FileSystem.writeAsStringAsync).toHaveBeenCalledWith(
      "file:///cache/action-1-recipio-cooking-record-2026-08.png",
      "iVBORw0KGgoAAA",
      { encoding: FileSystem.EncodingType.Base64 }
    );
    expect(MediaLibrary.saveToLibraryAsync).toHaveBeenCalledWith(
      "file:///cache/action-1-recipio-cooking-record-2026-08.png"
    );
    expectResult("saved");
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(
      "file:///cache/action-1-recipio-cooking-record-2026-08.png",
      { idempotent: true }
    );
  });

  it.each([
    ["write", "FILE_WRITE_FAILED"],
    ["photo", "PHOTO_SAVE_FAILED"],
  ] as const)("%s 단계 저장 실패를 성공으로 응답하지 않습니다", async (stage, code) => {
    if (stage === "write") {
      jest
        .mocked(FileSystem.writeAsStringAsync)
        .mockRejectedValueOnce(new Error("write failed"));
    } else {
      jest
        .mocked(MediaLibrary.saveToLibraryAsync)
        .mockRejectedValueOnce(new Error("save failed"));
    }

    await imageActionHandler.handle(createMessage("saveImage"), context);

    expectResult("failed", code);
    expect(sendToWebView).not.toHaveBeenCalledWith(
      "IMAGE_ACTION_RESULT",
      expect.objectContaining({ status: "saved" })
    );
  });

  it("shareImage 요청은 PNG 파일 URI와 MIME으로 공유 시트를 엽니다", async () => {
    await imageActionHandler.handle(createMessage("shareImage"), context);

    expect(Sharing.shareAsync).toHaveBeenCalledWith(
      "file:///cache/action-1-recipio-cooking-record-2026-08.png",
      {
        mimeType: "image/png",
        UTI: "public.png",
        dialogTitle: "요리 기록 공유",
      }
    );
    expectResult("presented");
    expect(MediaLibrary.saveToLibraryAsync).not.toHaveBeenCalled();
  });

  it("T-01 API 29에서는 쓰기 권한 허용 후 카드 영역을 사진 앱에 저장합니다", async () => {
    // `as` permitted: Jest에서는 네이티브 View를 만들 수 없고 captureRef는 호출 전에 mock됩니다.
    const captureTarget = {} as View;
    const nativeCaptureContext = {
      ...context,
      captureTargetRef: { current: captureTarget },
    };

    await imageActionHandler.handle(
      createNativeCaptureMessage("saveImage"),
      nativeCaptureContext
    );

    expect(MediaLibrary.requestPermissionsAsync).toHaveBeenCalledWith(true, []);
    expect(captureRef).toHaveBeenCalledWith(captureTarget, {
      format: "png",
      result: "tmpfile",
    });
    expect(ImageManipulator.manipulate).toHaveBeenCalledWith(
      "file:///cache/webview.png"
    );
    expect(mockCrop).toHaveBeenCalledWith({
      originX: 405,
      originY: 1080,
      width: 2700,
      height: 2700,
    });
    expect(mockResize).toHaveBeenCalledWith({ width: 1080, height: 1080 });
    expect(FileSystem.copyAsync).toHaveBeenCalledWith({
      from: "file:///cache/cropped.png",
      to: "file:///cache/action-2-recipio-cooking-record-2026-08.png",
    });
    expect(MediaLibrary.saveToLibraryAsync).toHaveBeenCalledWith(
      "file:///cache/action-2-recipio-cooking-record-2026-08.png"
    );
    expect(sendToWebView).toHaveBeenCalledWith("IMAGE_ACTION_RESULT", {
      v: 1,
      actionId: "action-2",
      action: "saveImage",
      status: "saved",
    });
    expect(releaseCapture).toHaveBeenCalledWith("file:///cache/webview.png");
  });

  it("T-02 API 29에서 쓰기 권한을 거부하면 캡처와 사진 저장을 실행하지 않습니다", async () => {
    jest.mocked(MediaLibrary.requestPermissionsAsync).mockResolvedValueOnce({
      status: MediaLibrary.PermissionStatus.DENIED,
      granted: false,
      canAskAgain: false,
      expires: "never",
    });

    await imageActionHandler.handle(
      createNativeCaptureMessage("saveImage"),
      context
    );

    expect(captureRef).not.toHaveBeenCalled();
    expect(MediaLibrary.saveToLibraryAsync).not.toHaveBeenCalled();
    expect(sendToWebView).toHaveBeenCalledWith("IMAGE_ACTION_RESULT", {
      v: 1,
      actionId: "action-2",
      action: "saveImage",
      status: "failed",
      errorCode: "PHOTO_SAVE_FAILED",
    });
  });

  it("T-03 API 33에서는 쓰기 권한을 요청하지 않고 사진을 저장합니다", async () => {
    setPlatform("android", 33);

    await imageActionHandler.handle(createMessage("saveImage"), context);

    expect(MediaLibrary.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(MediaLibrary.saveToLibraryAsync).toHaveBeenCalled();
    expectResult("saved");
  });

  it("T-04 iOS에서는 Android 쓰기 권한을 요청하지 않고 사진을 저장합니다", async () => {
    setPlatform("ios", "18.6");

    await imageActionHandler.handle(createMessage("saveImage"), context);

    expect(MediaLibrary.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(MediaLibrary.saveToLibraryAsync).toHaveBeenCalled();
    expectResult("saved");
  });

  it.each([
    [false, "SHARE_UNAVAILABLE"],
    [true, "SHARE_FAILED"],
  ] as const)("공유 가능 여부가 %s일 때 실패를 정확히 응답합니다", async (available, code) => {
    jest.mocked(Sharing.isAvailableAsync).mockResolvedValueOnce(available);
    if (available) {
      jest
        .mocked(Sharing.shareAsync)
        .mockRejectedValueOnce(new Error("share failed"));
    }

    await imageActionHandler.handle(createMessage("shareImage"), context);

    expectResult("failed", code);
    expect(sendToWebView).not.toHaveBeenCalledWith(
      "IMAGE_ACTION_RESULT",
      expect.objectContaining({ status: "presented" })
    );
    expect(FileSystem.deleteAsync).toHaveBeenCalled();
  });

  it("경로 문자가 포함된 파일명은 파일을 쓰지 않고 거부합니다", async () => {
    const message = createMessage("saveImage");
    if (message.payload) message.payload.fileName = "../record.png";

    await imageActionHandler.handle(message, context);

    expectResult("failed", "INVALID_PAYLOAD");
    expect(FileSystem.writeAsStringAsync).not.toHaveBeenCalled();
  });

  it("경로 문자가 포함된 요청 ID는 캐시 경로로 사용하지 않습니다", async () => {
    const message = createMessage("saveImage");
    if (message.payload) message.payload.actionId = "../action-1";

    await imageActionHandler.handle(message, context);

    expect(sendToWebView).toHaveBeenCalledWith(
      "IMAGE_ACTION_RESULT",
      expect.objectContaining({
        status: "failed",
        errorCode: "INVALID_PAYLOAD",
      })
    );
    expect(FileSystem.writeAsStringAsync).not.toHaveBeenCalled();
  });
});
