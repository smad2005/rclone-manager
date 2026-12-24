import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { FormControl } from '@angular/forms';
import { provideTranslateService } from '@ngx-translate/core';
import { MatDialogRef } from '@angular/material/dialog';
import { VaultModalComponent } from './vault-modal.component';
import { BiometricUnlockError, VaultService } from '../../../../services/security/vault.service';
import { NotificationService } from '../../../../services/ui/notification.service';
import { BackendTranslationService } from '../../../../services/i18n/backend-translation.service';

describe('VaultModalComponent', () => {
  let component: VaultModalComponent;
  let fixture: ComponentFixture<VaultModalComponent>;
  let vaultServiceMock: {
    isVaultEnabled: ReturnType<typeof signal<boolean>>;
    lockTimeoutSecs: ReturnType<typeof signal<number | null>>;
    isBusy: ReturnType<typeof signal<boolean>>;
    checkVaultStatus: ReturnType<typeof vi.fn>;
    enableVault: ReturnType<typeof vi.fn>;
    disableVault: ReturnType<typeof vi.fn>;
    changeVaultPassword: ReturnType<typeof vi.fn>;
    setVaultLockTimeout: ReturnType<typeof vi.fn>;
    lockVault: ReturnType<typeof vi.fn>;
    supportsBiometricUnlock: ReturnType<typeof vi.fn>;
    isBiometricUnlockEnabled: ReturnType<typeof vi.fn>;
    enableBiometricUnlock: ReturnType<typeof vi.fn>;
    disableBiometricUnlock: ReturnType<typeof vi.fn>;
    verifyVaultPassword: ReturnType<typeof vi.fn>;
    reenrollBiometricUnlock: ReturnType<typeof vi.fn>;
  };
  let notificationMock: {
    showSuccess: ReturnType<typeof vi.fn>;
    showError: ReturnType<typeof vi.fn>;
    showWarning: ReturnType<typeof vi.fn>;
    showInfo: ReturnType<typeof vi.fn>;
  };
  let dialogRefMock: {
    close: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    vaultServiceMock = {
      isVaultEnabled: signal(false),
      lockTimeoutSecs: signal<number | null>(300),
      isBusy: signal(false),
      checkVaultStatus: vi.fn().mockResolvedValue(undefined),
      enableVault: vi.fn().mockResolvedValue(undefined),
      disableVault: vi.fn().mockResolvedValue(undefined),
      changeVaultPassword: vi.fn().mockResolvedValue(undefined),
      setVaultLockTimeout: vi.fn().mockResolvedValue(undefined),
      lockVault: vi.fn().mockResolvedValue(undefined),
      supportsBiometricUnlock: vi.fn().mockReturnValue(false),
      isBiometricUnlockEnabled: vi.fn().mockReturnValue(false),
      enableBiometricUnlock: vi.fn().mockResolvedValue(undefined),
      disableBiometricUnlock: vi.fn(),
      verifyVaultPassword: vi.fn().mockResolvedValue(undefined),
      reenrollBiometricUnlock: vi.fn().mockResolvedValue(true),
    };

    notificationMock = {
      showSuccess: vi.fn(),
      showError: vi.fn(),
      showWarning: vi.fn(),
      showInfo: vi.fn(),
    };

    dialogRefMock = {
      close: vi.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [VaultModalComponent],
      providers: [
        provideTranslateService(),
        { provide: VaultService, useValue: vaultServiceMock },
        { provide: MatDialogRef, useValue: dialogRefMock },
        { provide: NotificationService, useValue: notificationMock },
        {
          provide: BackendTranslationService,
          useValue: { translateBackendMessage: vi.fn((err: unknown) => String(err)) },
        },
      ],
    })
      .overrideComponent(VaultModalComponent, {
        set: {
          template: '<div></div>',
        },
      })
      .compileComponents();

    fixture = TestBed.createComponent(VaultModalComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create the component and check vault status', () => {
    expect(component).toBeTruthy();
    expect(vaultServiceMock.checkVaultStatus).toHaveBeenCalled();
  });

  it('should close dialog when close() is called', () => {
    component.close();
    expect(dialogRefMock.close).toHaveBeenCalled();
  });

  it('should enable vault when enableForm is valid', async () => {
    component.enableForm.patchValue({
      password: 'new_secret_password',
      confirmPassword: 'new_secret_password',
      timeoutSecs: 900,
    });

    await component.submitEnableVault();

    expect(vaultServiceMock.enableVault).toHaveBeenCalledWith('new_secret_password', 900);
  });

  it('should not enable vault when passwords mismatch', async () => {
    component.enableForm.patchValue({
      password: 'new_secret_password',
      confirmPassword: 'different_password',
      timeoutSecs: 900,
    });

    await component.submitEnableVault();

    expect(vaultServiceMock.enableVault).not.toHaveBeenCalled();
  });

  it('shows the enable confirm field in error while the typed passwords differ', () => {
    component.enableForm.patchValue({ password: 'new_secret_password', confirmPassword: 'x' });
    const confirm = component.enableForm.get('confirmPassword') as FormControl;
    confirm.markAsDirty();

    expect(component.passwordErrorStateMatcher.isErrorState(confirm, null)).toBe(true);
  });

  it('should change password when form is valid', async () => {
    component.changePasswordForm.patchValue({
      currentPassword: 'current_pass',
      newPassword: 'new_secret_pass',
      confirmPassword: 'new_secret_pass',
    });

    await component.submitChangePassword();

    expect(vaultServiceMock.changeVaultPassword).toHaveBeenCalledWith(
      'current_pass',
      'new_secret_pass'
    );
  });

  it('should disable vault with confirmed password', async () => {
    component.disableForm.patchValue({
      password: 'master_password',
    });

    await component.submitDisableVault();

    expect(vaultServiceMock.disableVault).toHaveBeenCalledWith('master_password');
  });

  it('should update auto-lock timeout', async () => {
    await component.onTimeoutChange(1800);
    expect(vaultServiceMock.setVaultLockTimeout).toHaveBeenCalledWith(1800);
  });

  it('should lock vault and close dialog on lockNow()', async () => {
    await component.lockNow();
    expect(vaultServiceMock.lockVault).toHaveBeenCalled();
    expect(dialogRefMock.close).toHaveBeenCalled();
  });

  it('enables fingerprint enrollment along with the vault when the checkbox is checked', async () => {
    vaultServiceMock.supportsBiometricUnlock.mockReturnValue(true);
    component.ngOnInit();
    component.enableForm.patchValue({
      password: 'new_secret_password',
      confirmPassword: 'new_secret_password',
      biometricUnlock: true,
    });

    await component.submitEnableVault();

    expect(vaultServiceMock.enableVault).toHaveBeenCalledWith('new_secret_password', 300);
    expect(vaultServiceMock.enableBiometricUnlock).toHaveBeenCalledWith('new_secret_password');
    expect(component.biometricSupported()).toBe(true);
  });

  it('keeps the password-only vault when fingerprint enrollment is cancelled', async () => {
    vaultServiceMock.supportsBiometricUnlock.mockReturnValue(true);
    component.ngOnInit();
    component.enableForm.patchValue({
      password: 'new_secret_password',
      confirmPassword: 'new_secret_password',
      biometricUnlock: true,
    });
    vaultServiceMock.enableBiometricUnlock.mockRejectedValueOnce(
      new BiometricUnlockError('cancelled')
    );

    await component.submitEnableVault();

    expect(vaultServiceMock.enableVault).toHaveBeenCalled();
    expect(notificationMock.showWarning).toHaveBeenCalledWith('vault.biometric.errors.cancelled');
  });

  it('verifies the master password before enabling fingerprint later', async () => {
    vaultServiceMock.supportsBiometricUnlock.mockReturnValue(true);
    vaultServiceMock.isBiometricUnlockEnabled.mockReturnValueOnce(false).mockReturnValueOnce(true);
    component.ngOnInit();
    component.biometricEnrollmentForm.patchValue({ password: 'master_password' });

    await component.submitBiometricEnable();

    expect(vaultServiceMock.verifyVaultPassword).toHaveBeenCalledWith('master_password');
    expect(vaultServiceMock.enableBiometricUnlock).toHaveBeenCalledWith('master_password');
    expect(component.biometricEnabled()).toBe(true);
  });

  it('shows a biometric warning when master-password verification fails', async () => {
    vaultServiceMock.supportsBiometricUnlock.mockReturnValue(true);
    component.ngOnInit();
    component.biometricEnrollmentForm.patchValue({ password: 'wrong_password' });
    vaultServiceMock.verifyVaultPassword.mockRejectedValueOnce(
      'backendErrors.vault.invalidPassword'
    );

    await component.submitBiometricEnable();

    expect(vaultServiceMock.enableBiometricUnlock).not.toHaveBeenCalled();
    expect(notificationMock.showError).toHaveBeenCalledWith('backendErrors.vault.invalidPassword');
  });

  it('disables biometric data when fingerprint is turned off or the vault is disabled', () => {
    vaultServiceMock.supportsBiometricUnlock.mockReturnValue(true);
    vaultServiceMock.isBiometricUnlockEnabled.mockReturnValue(true);
    component.ngOnInit();
    vaultServiceMock.isBiometricUnlockEnabled.mockReturnValue(false);

    component.disableBiometric();
    expect(vaultServiceMock.disableBiometricUnlock).toHaveBeenCalledTimes(1);
    expect(component.biometricEnabled()).toBe(false);
  });

  it('re-enrolls fingerprint after a password change and warns if disabled', async () => {
    vaultServiceMock.supportsBiometricUnlock.mockReturnValue(true);
    vaultServiceMock.isBiometricUnlockEnabled.mockReturnValue(true);
    component.ngOnInit();
    component.changePasswordForm.patchValue({
      currentPassword: 'current_pass',
      newPassword: 'new_secret_pass',
      confirmPassword: 'new_secret_pass',
    });
    vaultServiceMock.reenrollBiometricUnlock.mockResolvedValueOnce(false);

    await component.submitChangePassword();

    expect(vaultServiceMock.reenrollBiometricUnlock).toHaveBeenCalledWith('new_secret_pass');
    expect(notificationMock.showWarning).toHaveBeenCalledWith(
      'vault.biometric.errors.reenrollFailed'
    );
  });

  it('clears native biometric data when the vault is disabled', async () => {
    component.disableForm.patchValue({ password: 'master_password' });
    await component.submitDisableVault();
    expect(vaultServiceMock.disableBiometricUnlock).toHaveBeenCalledOnce();
  });
});
