import { DestroyRef, inject, Injectable } from '@angular/core';
import { generatePrefixedId } from 'src/app/shared/utils';
import { androidBridge, AndroidBridge, isAndroid } from './api-client.service';

export type BiometricCapability =
  'available' | 'not_enrolled' | 'no_hardware' | 'security_update' | 'unavailable';

export type BiometricUnlockReason =
  BiometricCapability | 'cancelled' | 'invalidated' | 'lockout' | 'failed' | 'busy';

export class BiometricUnlockError extends Error {
  constructor(readonly reason: BiometricUnlockReason) {
    super(`Biometric unlock failed: ${reason}`);
    this.name = 'BiometricUnlockError';
  }
}

export const biometricErrorKey = (error: unknown): string =>
  `vault.biometric.errors.${error instanceof BiometricUnlockError ? error.reason : 'failed'}`;

interface BiometricResultDetail {
  operation?: 'enable' | 'unlock';
  requestId?: string;
  ok?: boolean;
  reason?: string;
}

const CAPABILITIES: ReadonlySet<string> = new Set([
  'available',
  'not_enrolled',
  'no_hardware',
  'security_update',
  'unavailable',
]);

const REASONS: ReadonlySet<string> = new Set([
  ...CAPABILITIES,
  'cancelled',
  'invalidated',
  'lockout',
  'failed',
  'busy',
]);

/**
 * Talks to `VaultBiometricBridge.kt` through the `__rclone__` JavaScript bridge.
 * The native side owns the Android Keystore key and the BiometricPrompt; the
 * decrypted vault password is pulled only after a successful authentication
 * and is never passed back through the CustomEvent payload.
 */
@Injectable({ providedIn: 'root' })
export class AndroidBiometricService {
  private readonly destroyRef = inject(DestroyRef);
  private readonly pending = new Map<
    string,
    { resolve: () => void; reject: (error: Error) => void }
  >();

  constructor() {
    window.addEventListener('android-vault-biometric', this.onResult);
    this.destroyRef.onDestroy(() => {
      window.removeEventListener('android-vault-biometric', this.onResult);
      for (const entry of this.pending.values()) {
        entry.reject(new BiometricUnlockError('cancelled'));
      }
      this.pending.clear();
    });
  }

  /** True only on Android with a bridge that supports the full biometric flow. */
  supportsBiometric(): boolean {
    return this.capability() === 'available' && this.hasBridgeMethods();
  }

  capability(): BiometricCapability {
    const capability = this.getBridge()?.getVaultBiometricCapability?.();
    return capability && CAPABILITIES.has(capability)
      ? (capability as BiometricCapability)
      : 'unavailable';
  }

  isEnabled(): boolean {
    return this.getBridge()?.isVaultBiometricEnabled?.() === true;
  }

  isPromptDeclined(): boolean {
    return this.getBridge()?.isVaultBiometricPromptDeclined?.() === true;
  }

  setPromptDeclined(declined: boolean): void {
    this.getBridge()?.setVaultBiometricPromptDeclined?.(declined);
  }

  /** Encrypts and stores the vault password behind a biometric-bound Keystore key. */
  enable(password: string): Promise<void> {
    return this.request('enable', requestId => {
      this.getBridge()?.enableVaultBiometric?.(password, requestId);
    });
  }

  /** Authenticates with BiometricPrompt and returns the decrypted vault password. */
  async unlock(): Promise<string> {
    await this.request('unlock', requestId => {
      this.getBridge()?.unlockVaultWithBiometric?.(requestId);
    });
    const password = this.getBridge()?.consumeVaultBiometricPassword?.() ?? '';
    if (!password) throw new BiometricUnlockError('failed');
    return password;
  }

  /** Deletes the Keystore key, encrypted password and native flags. */
  disable(): void {
    for (const entry of this.pending.values()) {
      entry.reject(new BiometricUnlockError('cancelled'));
    }
    this.pending.clear();
    this.getBridge()?.disableVaultBiometric?.();
  }

  private hasBridgeMethods(): boolean {
    const bridge = this.getBridge();
    return Boolean(
      bridge?.enableVaultBiometric &&
      bridge?.unlockVaultWithBiometric &&
      bridge?.consumeVaultBiometricPassword &&
      bridge?.disableVaultBiometric
    );
  }

  private getBridge(): AndroidBridge | undefined {
    return isAndroid() ? androidBridge() : undefined;
  }

  private request(
    operation: 'enable' | 'unlock',
    start: (requestId: string) => void
  ): Promise<void> {
    if (!this.hasBridgeMethods()) {
      return Promise.reject(new BiometricUnlockError('unavailable'));
    }
    if (this.pending.size > 0) {
      return Promise.reject(new BiometricUnlockError('busy'));
    }
    const requestId = generatePrefixedId('bio');
    return new Promise<void>((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      try {
        start(requestId);
      } catch {
        this.pending.delete(requestId);
        reject(new BiometricUnlockError('failed'));
      }
    });
  }

  private readonly onResult = (event: Event): void => {
    const detail = (event as CustomEvent<BiometricResultDetail>).detail;
    if (!detail?.requestId) return;
    const entry = this.pending.get(detail.requestId);
    if (!entry) return;
    this.pending.delete(detail.requestId);
    if (detail.ok === true) {
      entry.resolve();
    } else {
      entry.reject(
        new BiometricUnlockError(
          detail.reason && REASONS.has(detail.reason)
            ? (detail.reason as BiometricUnlockReason)
            : 'failed'
        )
      );
    }
  };
}
