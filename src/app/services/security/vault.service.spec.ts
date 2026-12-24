import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { VaultService } from './vault.service';
import { EventListenersService } from '../infrastructure/system/event-listeners.service';
import { NotificationService } from '../ui/notification.service';
import { ApiClientService } from '../infrastructure/platform/api-client.service';
import { TranslateService } from '@ngx-translate/core';
import { BackendTranslationService } from '../i18n/backend-translation.service';
import { SseClientService } from '../infrastructure/platform/sse-client.service';
import {
  AndroidBiometricService,
  BiometricUnlockError,
} from '../infrastructure/platform/android-biometric.service';
import { VaultStatePayload } from '@app/types';

describe('VaultService', () => {
  let service: VaultService;
  let vaultStateSubject: Subject<VaultStatePayload>;
  let apiClientMock: { invoke: ReturnType<typeof vi.fn> };
  let biometricMock: {
    supportsBiometric: ReturnType<typeof vi.fn>;
    isEnabled: ReturnType<typeof vi.fn>;
    isPromptDeclined: ReturnType<typeof vi.fn>;
    setPromptDeclined: ReturnType<typeof vi.fn>;
    enable: ReturnType<typeof vi.fn>;
    unlock: ReturnType<typeof vi.fn>;
    disable: ReturnType<typeof vi.fn>;
  };
  let notificationMock: {
    showSuccess: ReturnType<typeof vi.fn>;
    showError: ReturnType<typeof vi.fn>;
    showWarning: ReturnType<typeof vi.fn>;
    showInfo: ReturnType<typeof vi.fn>;
    confirmModal: ReturnType<typeof vi.fn>;
  };
  let eventListenersMock: {
    listenToVaultState: ReturnType<typeof vi.fn>;
    listenToServerConnection: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vaultStateSubject = new Subject<VaultStatePayload>();
    apiClientMock = { invoke: vi.fn() };
    biometricMock = {
      supportsBiometric: vi.fn().mockReturnValue(false),
      isEnabled: vi.fn().mockReturnValue(false),
      isPromptDeclined: vi.fn().mockReturnValue(false),
      setPromptDeclined: vi.fn((declined: boolean) => {
        biometricMock.isPromptDeclined.mockReturnValue(declined);
      }),
      enable: vi.fn().mockResolvedValue(undefined),
      unlock: vi.fn().mockResolvedValue('master-password'),
      disable: vi.fn(),
    };
    notificationMock = {
      showSuccess: vi.fn(),
      showError: vi.fn(),
      showWarning: vi.fn(),
      showInfo: vi.fn(),
      confirmModal: vi.fn().mockResolvedValue(false),
    };
    eventListenersMock = {
      listenToVaultState: vi.fn().mockReturnValue(vaultStateSubject.asObservable()),
      listenToServerConnection: vi.fn().mockReturnValue(of()),
    };

    TestBed.configureTestingModule({
      providers: [
        VaultService,
        { provide: EventListenersService, useValue: eventListenersMock },
        { provide: ApiClientService, useValue: apiClientMock },
        { provide: NotificationService, useValue: notificationMock },
        { provide: AndroidBiometricService, useValue: biometricMock },
        {
          provide: TranslateService,
          useValue: {
            instant: vi.fn((key: string) => key),
            getCurrentLang: vi.fn().mockReturnValue('en-US'),
            use: vi.fn().mockReturnValue(of({})),
          },
        },
        {
          provide: BackendTranslationService,
          useValue: {
            translateBackendMessage: vi.fn((err: unknown) => String(err)),
          },
        },
        {
          provide: SseClientService,
          useValue: {
            listen: vi.fn().mockReturnValue(of()),
          },
        },
      ],
    });

    service = TestBed.inject(VaultService);
  });

  it('should initialize with default signals and unknown status', () => {
    expect(service.isStatusKnown()).toBe(false);
    expect(service.isVaultEnabled()).toBe(false);
    expect(service.isVaultLocked()).toBe(false);
    expect(service.lockTimeoutSecs()).toBeNull();
  });

  it('should update signals and mark status known on vault state events', () => {
    vaultStateSubject.next({
      event: 'locked',
      isLocked: true,
      isEnabled: true,
      lockTimeout: 300,
    });

    expect(service.isStatusKnown()).toBe(true);
    expect(service.isVaultEnabled()).toBe(true);
    expect(service.isVaultLocked()).toBe(true);
    expect(service.lockTimeoutSecs()).toBe(300);

    vaultStateSubject.next({
      event: 'unlocked',
      isLocked: false,
      isEnabled: true,
      lockTimeout: null,
    });

    expect(service.isVaultLocked()).toBe(false);
    expect(service.lockTimeoutSecs()).toBeNull();
  });

  it('should explicitly clear timeout when null is received', () => {
    vaultStateSubject.next({
      event: 'timeout_changed',
      isLocked: false,
      isEnabled: true,
      lockTimeout: 600,
    });
    expect(service.lockTimeoutSecs()).toBe(600);

    vaultStateSubject.next({
      event: 'timeout_changed',
      isLocked: false,
      isEnabled: true,
      lockTimeout: null,
    });
    expect(service.lockTimeoutSecs()).toBeNull();
  });

  it('should check vault status and update signals', async () => {
    apiClientMock.invoke.mockResolvedValueOnce({
      enabled: true,
      isLocked: true,
      lockTimeoutSecs: 600,
    });

    const info = await service.checkVaultStatus();

    expect(info.enabled).toBe(true);
    expect(service.isStatusKnown()).toBe(true);
    expect(service.isVaultEnabled()).toBe(true);
    expect(service.isVaultLocked()).toBe(true);
    expect(service.lockTimeoutSecs()).toBe(600);
  });

  it('should mark status as unknown and throw if checkVaultStatus fails', async () => {
    apiClientMock.invoke.mockRejectedValueOnce(new Error('Backend offline'));

    await expect(service.checkVaultStatus()).rejects.toThrow('Backend offline');
    expect(service.isStatusKnown()).toBe(false);
  });

  it('loads the public language before exposing the locked screen, without reading settings', async () => {
    const translation = new Subject<Record<string, string>>();
    const translate = TestBed.inject(TranslateService);
    vi.mocked(translate.use).mockReturnValue(translation.asObservable());
    apiClientMock.invoke.mockResolvedValueOnce({
      enabled: true,
      isLocked: true,
      language: 'tr-TR',
      lockTimeoutSecs: 300,
    });

    const pending = service.checkVaultStatus();
    await Promise.resolve();
    expect(translate.use).toHaveBeenCalledWith('tr-TR');
    expect(service.isStatusKnown()).toBe(false);
    translation.next({});
    await pending;
    expect(service.isVaultLocked()).toBe(true);
    expect(apiClientMock.invoke).toHaveBeenCalledExactlyOnceWith('get_vault_info', undefined);
  });

  it('does not overwrite a newer lock event while the public language loads', async () => {
    const translation = new Subject<Record<string, string>>();
    vi.mocked(TestBed.inject(TranslateService).use).mockReturnValue(translation.asObservable());
    apiClientMock.invoke.mockResolvedValueOnce({
      enabled: true,
      isLocked: false,
      language: 'tr-TR',
    });
    const pending = service.checkVaultStatus();
    await Promise.resolve();
    vaultStateSubject.next({ event: 'locked', isLocked: true, isEnabled: true, lockTimeout: null });
    translation.next({});
    await pending;
    expect(service.isVaultLocked()).toBe(true);
  });

  it('hides an open UI as soon as a locked query returns, before translations finish', async () => {
    vaultStateSubject.next({ event: 'unlocked', isLocked: false, isEnabled: true });
    const translation = new Subject<Record<string, string>>();
    vi.mocked(TestBed.inject(TranslateService).use).mockReturnValue(translation.asObservable());
    apiClientMock.invoke.mockResolvedValueOnce({
      enabled: true,
      isLocked: true,
      language: 'tr-TR',
    });

    const pending = service.checkVaultStatus();
    await Promise.resolve();
    expect(service.isAccessible()).toBe(false);
    expect(service.isVaultLocked()).toBe(true);
    translation.next({});
    await pending;
  });

  it('should invoke unlock and lock without optimistically mutating signals', async () => {
    apiClientMock.invoke.mockResolvedValue(undefined);

    await service.unlockVault('test-password');
    expect(apiClientMock.invoke).toHaveBeenCalledWith('unlock_vault', {
      password: 'test-password',
    });

    await service.lockVault();
    expect(apiClientMock.invoke).toHaveBeenCalledWith('lock_vault', undefined);
  });

  it('should invoke enable and disable commands', async () => {
    apiClientMock.invoke.mockResolvedValue(undefined);

    await service.enableVault('test-password', 900);
    expect(apiClientMock.invoke).toHaveBeenCalledWith('enable_vault', {
      password: 'test-password',
      timeoutSecs: 900,
    });

    await service.disableVault('test-password');
    expect(apiClientMock.invoke).toHaveBeenCalledWith('disable_vault', {
      password: 'test-password',
    });
  });

  it('should invoke set_vault_lock_timeout with notification', async () => {
    apiClientMock.invoke.mockResolvedValue(undefined);

    await service.setVaultLockTimeout(120);
    expect(apiClientMock.invoke).toHaveBeenCalledWith('set_vault_lock_timeout', {
      timeoutSecs: 120,
    });
  });
  it('does not overwrite a lock event with an older status response', async () => {
    let resolve!: (info: { enabled: boolean; isLocked: boolean }) => void;
    apiClientMock.invoke.mockReturnValueOnce(
      new Promise(done => {
        resolve = done;
      })
    );
    const pending = service.checkVaultStatus();
    vaultStateSubject.next({
      event: 'auto_locked',
      isLocked: true,
      isEnabled: true,
      lockTimeout: null,
    });
    resolve({ enabled: true, isLocked: false });
    await pending;
    expect(service.isVaultLocked()).toBe(true);
  });

  it('does not discard a newer event when an old query fails', async () => {
    let reject!: (error: Error) => void;
    apiClientMock.invoke.mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      })
    );
    const pending = service.checkVaultStatus();
    vaultStateSubject.next({ event: 'locked', isLocked: true, isEnabled: true, lockTimeout: null });
    reject(new Error('Disconnected'));
    await expect(pending).rejects.toThrow('Disconnected');
    expect(service.isStatusKnown()).toBe(true);
    expect(service.isVaultLocked()).toBe(true);
  });

  it('does not expose biometric unlock on unsupported platforms', async () => {
    expect(service.supportsBiometricUnlock()).toBe(false);
    expect(service.isBiometricUnlockEnabled()).toBe(false);
    await expect(service.enableBiometricUnlock('pw')).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect(biometricMock.enable).not.toHaveBeenCalled();
  });

  it('unlocks via biometric password and clears it afterwards', async () => {
    biometricMock.supportsBiometric.mockReturnValue(true);
    biometricMock.isEnabled.mockReturnValue(true);
    apiClientMock.invoke.mockImplementation((command: string) =>
      command === 'get_vault_info'
        ? Promise.resolve({ enabled: true, isLocked: false })
        : Promise.resolve(undefined)
    );

    await service.unlockWithBiometric();

    expect(biometricMock.unlock).toHaveBeenCalledOnce();
    expect(apiClientMock.invoke).toHaveBeenCalledWith('unlock_vault', {
      password: 'master-password',
    });
  });

  it('disables biometric data when the decrypted password is stale', async () => {
    biometricMock.supportsBiometric.mockReturnValue(true);
    biometricMock.isEnabled.mockReturnValue(true);
    apiClientMock.invoke.mockImplementation((command: string) => {
      if (command === 'get_vault_info') return Promise.resolve({ enabled: true, isLocked: true });
      return Promise.reject('backendErrors.vault.invalidPassword');
    });

    await expect(service.unlockWithBiometric()).rejects.toBe('backendErrors.vault.invalidPassword');
    expect(biometricMock.disable).toHaveBeenCalledOnce();
  });

  it('re-encrypts the new password after a master-password change', async () => {
    biometricMock.supportsBiometric.mockReturnValue(true);
    biometricMock.isEnabled.mockReturnValue(true);

    expect(await service.reenrollBiometricUnlock('new-password')).toBe(true);
    expect(biometricMock.disable).toHaveBeenCalledOnce();
    expect(biometricMock.enable).toHaveBeenCalledWith('new-password');
  });

  it('leaves fingerprint disabled when re-enrollment is cancelled', async () => {
    biometricMock.supportsBiometric.mockReturnValue(true);
    biometricMock.isEnabled.mockReturnValue(true);
    biometricMock.enable.mockRejectedValueOnce(new BiometricUnlockError('cancelled'));

    expect(await service.reenrollBiometricUnlock('new-password')).toBe(false);
    expect(biometricMock.disable).toHaveBeenCalledOnce();
  });

  it('offers enrollment once and remembers a decline', async () => {
    biometricMock.supportsBiometric.mockReturnValue(true);
    notificationMock.confirmModal.mockResolvedValueOnce(false);

    await service.maybeOfferBiometricEnrollment('master-password');
    await service.maybeOfferBiometricEnrollment('master-password');

    expect(notificationMock.confirmModal).toHaveBeenCalledOnce();
    expect(biometricMock.setPromptDeclined).toHaveBeenCalledWith(true);
    expect(biometricMock.enable).not.toHaveBeenCalled();
  });

  it('enables biometric unlock from the offer confirmation', async () => {
    biometricMock.supportsBiometric.mockReturnValue(true);
    notificationMock.confirmModal.mockResolvedValueOnce(true);

    await service.maybeOfferBiometricEnrollment('master-password');

    expect(biometricMock.enable).toHaveBeenCalledWith('master-password');
    expect(notificationMock.showSuccess).toHaveBeenCalledWith('vault.biometric.offer.enabled');
  });

  it('shows a localized warning when enrollment fails', async () => {
    biometricMock.supportsBiometric.mockReturnValue(true);
    notificationMock.confirmModal.mockResolvedValueOnce(true);
    biometricMock.enable.mockRejectedValueOnce(new BiometricUnlockError('lockout'));

    await service.maybeOfferBiometricEnrollment('master-password');

    expect(notificationMock.showWarning).toHaveBeenCalledWith('vault.biometric.errors.lockout');
  });
});
