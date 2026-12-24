import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
  AndroidBiometricService,
  BiometricUnlockError,
  biometricErrorKey,
} from './android-biometric.service';
import type { AndroidBridge } from './api-client.service';

type WithBridge = Window & { __rclone__?: AndroidBridge };

const setAndroidUserAgent = (android: boolean): void => {
  Object.defineProperty(navigator, 'userAgent', {
    value: android
      ? 'Mozilla/5.0 (Linux; Android 14)'
      : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    configurable: true,
  });
};

describe('AndroidBiometricService', () => {
  let bridge: {
    getVaultBiometricCapability: Mock<() => string>;
    isVaultBiometricEnabled: Mock<() => boolean>;
    isVaultBiometricPromptDeclined: Mock<() => boolean>;
    setVaultBiometricPromptDeclined: Mock<(declined: boolean) => void>;
    enableVaultBiometric: Mock<(password: string, requestId: string) => void>;
    unlockVaultWithBiometric: Mock<(requestId: string) => void>;
    consumeVaultBiometricPassword: Mock<() => string>;
    disableVaultBiometric: Mock<() => void>;
  };
  let service: AndroidBiometricService;

  const emitResult = (detail: Record<string, unknown>): void => {
    window.dispatchEvent(new CustomEvent('android-vault-biometric', { detail }));
  };

  beforeEach(() => {
    setAndroidUserAgent(true);
    bridge = {
      getVaultBiometricCapability: vi.fn(() => 'available'),
      isVaultBiometricEnabled: vi.fn(() => false),
      isVaultBiometricPromptDeclined: vi.fn(() => false),
      setVaultBiometricPromptDeclined: vi.fn(),
      enableVaultBiometric: vi.fn(),
      unlockVaultWithBiometric: vi.fn(),
      consumeVaultBiometricPassword: vi.fn(() => 'master-password'),
      disableVaultBiometric: vi.fn(),
    };
    (window as WithBridge).__rclone__ = bridge;
    TestBed.configureTestingModule({});
    service = TestBed.inject(AndroidBiometricService);
  });

  afterEach(() => {
    delete (window as WithBridge).__rclone__;
    setAndroidUserAgent(false);
  });

  it('reports unsupported outside Android or without a complete bridge', () => {
    expect(service.supportsBiometric()).toBe(true);
    setAndroidUserAgent(false);
    expect(service.supportsBiometric()).toBe(false);
    setAndroidUserAgent(true);
    (window as WithBridge).__rclone__ = {};
    expect(service.supportsBiometric()).toBe(false);
  });

  it('exposes capability, enabled and declined flags', () => {
    bridge.getVaultBiometricCapability.mockReturnValue('not_enrolled');
    bridge.isVaultBiometricEnabled.mockReturnValue(true);
    bridge.isVaultBiometricPromptDeclined.mockReturnValue(true);

    expect(service.capability()).toBe('not_enrolled');
    expect(service.isEnabled()).toBe(true);
    expect(service.isPromptDeclined()).toBe(true);
    service.setPromptDeclined(false);
    expect(bridge.setVaultBiometricPromptDeclined).toHaveBeenCalledWith(false);
  });

  it('resolves enable on the matching native result and ignores other request ids', async () => {
    const pending = service.enable('master-password');
    const requestId = bridge.enableVaultBiometric.mock.calls[0][1] as string;
    expect(requestId).toMatch(/^bio/);
    expect(bridge.enableVaultBiometric).toHaveBeenCalledWith('master-password', requestId);

    emitResult({ operation: 'enable', requestId: 'bio-other', ok: true });
    emitResult({ operation: 'enable', requestId, ok: true });
    await expect(pending).resolves.toBeUndefined();
  });

  it('returns the decrypted password only after a successful unlock', async () => {
    const pending = service.unlock();
    const requestId = bridge.unlockVaultWithBiometric.mock.calls[0][0] as string;
    emitResult({ operation: 'unlock', requestId, ok: true });

    await expect(pending).resolves.toBe('master-password');
    expect(bridge.consumeVaultBiometricPassword).toHaveBeenCalledOnce();
  });

  it('maps native failure reasons and produces localized error keys', async () => {
    const pending = service.unlock();
    const requestId = bridge.unlockVaultWithBiometric.mock.calls[0][0] as string;
    emitResult({ operation: 'unlock', requestId, ok: false, reason: 'invalidated' });

    await expect(pending).rejects.toMatchObject({ reason: 'invalidated' });
    expect(biometricErrorKey(new BiometricUnlockError('lockout'))).toBe(
      'vault.biometric.errors.lockout'
    );
    expect(biometricErrorKey(new Error('other'))).toBe('vault.biometric.errors.failed');
  });

  it('falls back to failed for unknown reasons', async () => {
    const pending = service.enable('pw');
    const requestId = bridge.enableVaultBiometric.mock.calls[0][1] as string;
    emitResult({ operation: 'enable', requestId, ok: false, reason: 'surprise' });

    await expect(pending).rejects.toMatchObject({ reason: 'failed' });
  });

  it('rejects concurrent prompts with busy', async () => {
    const first = service.unlock();
    await expect(service.unlock()).rejects.toMatchObject({ reason: 'busy' });
    const requestId = bridge.unlockVaultWithBiometric.mock.calls[0][0] as string;
    emitResult({ operation: 'unlock', requestId, ok: true });
    await first;
  });

  it('cancels pending requests on disable', async () => {
    const pending = service.unlock();
    service.disable();
    await expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
    expect(bridge.disableVaultBiometric).toHaveBeenCalledOnce();
  });
});
