import * as FileSystem from "expo-file-system/legacy";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import type { RefObject } from "react";
import { PixelRatio, type View } from "react-native";
import { captureRef, releaseCapture } from "react-native-view-shot";

import type { NativeCaptureImageActionPayload } from "@/shared/types";

const OUTPUT_SIZE = 1080;
const MAX_CAPTURE_DIMENSION = 4096;

export class NativeImageCaptureError extends Error {}

type PreparedNativeImage = {
  uri: string;
  cleanup: () => Promise<void>;
};

export const captureNativeImage = async (
  payload: NativeCaptureImageActionPayload,
  captureTargetRef: RefObject<View | null>
): Promise<PreparedNativeImage> => {
  const captureTarget = captureTargetRef.current;
  if (!captureTarget || !FileSystem.cacheDirectory) {
    throw new NativeImageCaptureError();
  }

  const maxViewportDimension = Math.max(
    payload.capture.viewport.width,
    payload.capture.viewport.height
  );
  const scale = Math.min(
    PixelRatio.get(),
    MAX_CAPTURE_DIMENSION / maxViewportDimension
  );
  const captureWidth = Math.round(payload.capture.viewport.width * scale);
  const captureHeight = Math.round(payload.capture.viewport.height * scale);
  let captureUri: string | null = null;
  let manipulatedUri: string | null = null;
  let exportUri: string | null = null;

  const cleanup = async (): Promise<void> => {
    if (captureUri) {
      try {
        releaseCapture(captureUri);
      } catch {}
    }
    await Promise.all(
      [manipulatedUri, exportUri]
        .filter((uri): uri is string => uri !== null)
        .map((uri) =>
          FileSystem.deleteAsync(uri, { idempotent: true }).catch(
            () => undefined
          )
        )
    );
  };

  try {
    captureUri = await captureRef(captureTarget, {
      format: "png",
      result: "tmpfile",
      width: captureWidth,
      height: captureHeight,
    });
    const cropRect = getPixelCropRect(
      payload,
      captureWidth,
      captureHeight
    );
    const manipulator = ImageManipulator.manipulate(captureUri);
    manipulator.crop(cropRect).resize({
      width: OUTPUT_SIZE,
      height: OUTPUT_SIZE,
    });
    const renderedImage = await manipulator.renderAsync();
    const savedImage = await renderedImage.saveAsync({
      compress: 1,
      format: SaveFormat.PNG,
    });
    manipulatedUri = savedImage.uri;
    exportUri = `${FileSystem.cacheDirectory}${payload.actionId}-${payload.fileName}`;
    await FileSystem.copyAsync({ from: manipulatedUri, to: exportUri });

    return { uri: exportUri, cleanup };
  } catch {
    await cleanup();
    throw new NativeImageCaptureError();
  }
};

const getPixelCropRect = (
  payload: NativeCaptureImageActionPayload,
  captureWidth: number,
  captureHeight: number
) => {
  const { viewport, rect } = payload.capture;
  const scaleX = captureWidth / viewport.width;
  const scaleY = captureHeight / viewport.height;
  const originX = Math.max(0, Math.floor(rect.x * scaleX));
  const originY = Math.max(0, Math.floor(rect.y * scaleY));
  const right = Math.min(
    captureWidth,
    Math.ceil((rect.x + rect.width) * scaleX)
  );
  const bottom = Math.min(
    captureHeight,
    Math.ceil((rect.y + rect.height) * scaleY)
  );

  return {
    originX,
    originY,
    width: right - originX,
    height: bottom - originY,
  };
};
