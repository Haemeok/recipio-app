import * as FileSystem from "expo-file-system/legacy";
import * as MediaLibrary from "expo-media-library";
import * as Sharing from "expo-sharing";

import type {
  ImageActionPayload,
  ImageActionResultPayload,
  NativeImageAction,
  NativeImageActionErrorCode,
} from "@/shared/types";

import type { BridgeHandler, HandlerContext } from "./types";

const PNG_FILE_NAME_PATTERN = /^[A-Za-z0-9._-]+\.png$/;
const ACTION_ID_PATTERN = /^[A-Za-z0-9-]+$/;

class ImageActionOperationError extends Error {
  constructor(readonly code: NativeImageActionErrorCode) {
    super(code);
  }
}

export const imageActionHandler: BridgeHandler<ImageActionPayload> = {
  handle: async (message, context) => {
    if (!context) return;
    const payload = parseImageActionPayload(message.payload);
    if (!payload) {
      sendFailure(
        context,
        getActionId(message.payload),
        getAction(message.payload),
        "INVALID_PAYLOAD"
      );
      return;
    }
    sendResult(context, payload, "accepted");
    await processImageAction(payload, context);
  },
};

const processImageAction = async (
  payload: ImageActionPayload,
  context: HandlerContext
): Promise<void> => {
  let uri: string | null = null;
  try {
    uri = await writeImageFile(payload);
    if (payload.action === "saveImage") {
      await MediaLibrary.saveToLibraryAsync(uri);
      sendResult(context, payload, "saved");
    } else {
      await shareImageFile(uri, payload.mimeType);
      sendResult(context, payload, "presented");
    }
  } catch (error) {
    sendFailure(
      context,
      payload.actionId,
      payload.action,
      getOperationErrorCode(error, payload.action)
    );
  } finally {
    if (uri) {
      await FileSystem.deleteAsync(uri, { idempotent: true }).catch(
        () => undefined
      );
    }
  }
};

const writeImageFile = async (
  payload: ImageActionPayload
): Promise<string> => {
  if (!FileSystem.cacheDirectory) {
    throw new ImageActionOperationError("FILE_WRITE_FAILED");
  }
  const uri = `${FileSystem.cacheDirectory}${payload.actionId}-${payload.fileName}`;
  try {
    await FileSystem.writeAsStringAsync(uri, payload.base64, {
      encoding: FileSystem.EncodingType.Base64,
    });
    return uri;
  } catch {
    throw new ImageActionOperationError("FILE_WRITE_FAILED");
  }
};

const shareImageFile = async (
  uri: string,
  mimeType: ImageActionPayload["mimeType"]
): Promise<void> => {
  if (!(await Sharing.isAvailableAsync())) {
    throw new ImageActionOperationError("SHARE_UNAVAILABLE");
  }
  await Sharing.shareAsync(uri, {
    mimeType,
    UTI: "public.png",
    dialogTitle: "요리 기록 공유",
  });
};

const parseImageActionPayload = (
  value: unknown
): ImageActionPayload | null => {
  if (
    !isObject(value) ||
    value.v !== 1 ||
    typeof value.actionId !== "string" ||
    !ACTION_ID_PATTERN.test(value.actionId) ||
    (value.action !== "saveImage" && value.action !== "shareImage") ||
    typeof value.fileName !== "string" ||
    !PNG_FILE_NAME_PATTERN.test(value.fileName) ||
    value.mimeType !== "image/png" ||
    typeof value.base64 !== "string" ||
    value.base64.length === 0
  ) {
    return null;
  }
  return {
    v: 1,
    actionId: value.actionId,
    action: value.action,
    fileName: value.fileName,
    mimeType: "image/png",
    base64: value.base64,
  };
};

const getOperationErrorCode = (
  error: unknown,
  action: NativeImageAction
): NativeImageActionErrorCode => {
  if (error instanceof ImageActionOperationError) return error.code;
  return action === "saveImage" ? "PHOTO_SAVE_FAILED" : "SHARE_FAILED";
};

const sendResult = (
  context: HandlerContext,
  payload: ImageActionPayload,
  status: "accepted" | "saved" | "presented"
): void => {
  context.sendToWebView<ImageActionResultPayload>("IMAGE_ACTION_RESULT", {
    v: 1,
    actionId: payload.actionId,
    action: payload.action,
    status,
  });
};

const sendFailure = (
  context: HandlerContext,
  actionId: string,
  action: NativeImageAction,
  errorCode: NativeImageActionErrorCode
): void => {
  context.sendToWebView<ImageActionResultPayload>("IMAGE_ACTION_RESULT", {
    v: 1,
    actionId,
    action,
    status: "failed",
    errorCode,
  });
};

const getActionId = (value: unknown): string =>
  isObject(value) && typeof value.actionId === "string"
    ? value.actionId
    : "unknown";

const getAction = (value: unknown): NativeImageAction =>
  isObject(value) && value.action === "shareImage"
    ? "shareImage"
    : "saveImage";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
