import { Platform } from 'react-native';
import { androidBillingService, iosBillingService } from '@/features/billing';
import { cookieBackupService } from '@/shared/lib/cookie-backup';
import type { AuthStatePayload, BridgeMessage } from '@/shared/types';
import type { BridgeHandler, HandlerContext } from './types';

let lastAuthenticatedUserId: string | null = null;

const normalizeUserId = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const resetPlatformBillingAccountState = (
  reason: 'logout' | 'account_changed'
): void => {
  if (Platform.OS === 'ios') {
    iosBillingService.resetAccountState(reason);
  } else if (Platform.OS === 'android') {
    androidBillingService.resetAccountState(reason);
  }
};

export const resetAuthStateHandlerForTests = (): void => {
  lastAuthenticatedUserId = null;
};

/**
 * 웹에서 인증 상태 변경 알림을 받아 쿠키 백업과 네이티브 결제 계정 상태를 동기화
 *
 * 웹 프론트엔드에서 보내는 메시지:
 * { type: 'AUTH_STATE_CHANGED', payload: { event: 'login' | 'refresh' | 'logout', userId?: string } }
 *
 * 참고: WebView 쿠키 자체는 웹 측에서 관리. 여기선 AsyncStorage 백업과 네이티브 결제 상태만 갱신/삭제.
 */
export const authStateHandler: BridgeHandler<AuthStatePayload> = {
  handle: async (
    message: BridgeMessage<AuthStatePayload>,
    context?: HandlerContext
  ) => {
    const event = message.payload?.event;

    if (!event) {
      console.warn('[AuthStateHandler] Missing event in payload');
      return;
    }

    switch (event) {
      case 'login': {
        const nextUserId = normalizeUserId(message.payload?.userId);
        const isSameKnownUser =
          nextUserId !== null && lastAuthenticatedUserId === nextUserId;

        if (!isSameKnownUser) {
          resetPlatformBillingAccountState('account_changed');
        }
        lastAuthenticatedUserId = nextUserId;

        console.log('[AuthStateHandler] login — backing up cookies');
        await cookieBackupService.backup({
          send: context?.sendToWebView,
          trigger: 'web-event-login',
        });
        break;
      }

      case 'refresh':
        console.log('[AuthStateHandler] refresh — backing up cookies');
        await cookieBackupService.backup({
          send: context?.sendToWebView,
          trigger: 'web-event-refresh',
        });
        break;

      case 'logout':
        console.log('[AuthStateHandler] logout — clearing backup');
        lastAuthenticatedUserId = null;
        resetPlatformBillingAccountState('logout');
        await cookieBackupService.clear();
        break;

      default:
        console.warn('[AuthStateHandler] Unknown event:', event);
    }
  },
};
