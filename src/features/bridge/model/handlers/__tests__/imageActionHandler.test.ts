import * as FileSystem from "expo-file-system/legacy";
import * as MediaLibrary from "expo-media-library";
import * as Sharing from "expo-sharing";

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
  deleteAsync: jest.fn(),
}));

jest.mock("expo-media-library", () => ({
  saveToLibraryAsync: jest.fn(),
}));

jest.mock("expo-sharing", () => ({
  isAvailableAsync: jest.fn(),
  shareAsync: jest.fn(),
}));

const sendToWebView = jest.fn();
const context: HandlerContext = {
  webViewRef: { current: null },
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
    jest.mocked(FileSystem.writeAsStringAsync).mockResolvedValue();
    jest.mocked(FileSystem.deleteAsync).mockResolvedValue();
    jest.mocked(MediaLibrary.saveToLibraryAsync).mockResolvedValue();
    jest.mocked(Sharing.isAvailableAsync).mockResolvedValue(true);
    jest.mocked(Sharing.shareAsync).mockResolvedValue();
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
