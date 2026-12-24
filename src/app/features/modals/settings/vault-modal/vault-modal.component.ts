import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogRef } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import {
  BiometricUnlockError,
  biometricErrorKey,
  VaultService,
} from '../../../../services/security/vault.service';
import { BackendTranslationService } from '../../../../services/i18n/backend-translation.service';
import { NotificationService } from '../../../../services/ui/notification.service';
import { ValidatorRegistryService } from '../../../../services/ui/validation/validator-registry.service';
import { EscapeCloseDirective } from '../../../../shared/directives/escape-close.directive';
import { AlertBannerComponent } from '../../../../shared/components/alert-banner/alert-banner.component';
import { passwordMismatchErrorStateMatcher } from '../../../../shared/validators/entity.validators';

import { PillDirective } from '../../../../shared/directives/pill.directive';
interface TimeoutOption {
  value: number;
  labelKey: string;
}

@Component({
  selector: 'app-vault-modal',
  hostDirectives: [EscapeCloseDirective],
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatExpansionModule,
    MatCheckboxModule,
    TranslatePipe,
    AlertBannerComponent,
    PillDirective,
  ],
  templateUrl: './vault-modal.component.html',
  styleUrls: ['./vault-modal.component.scss', '../../../../styles/_shared-modal.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VaultModalComponent implements OnInit {
  private readonly dialogRef = inject(MatDialogRef<VaultModalComponent>);
  private readonly vaultService = inject(VaultService);
  private readonly fb = inject(FormBuilder);
  private readonly validatorRegistry = inject(ValidatorRegistryService);
  private readonly notificationService = inject(NotificationService);
  private readonly translate = inject(TranslateService);
  private readonly backendTranslation = inject(BackendTranslationService);

  readonly isVaultEnabled = this.vaultService.isVaultEnabled;
  readonly lockTimeoutSecs = this.vaultService.lockTimeoutSecs;
  readonly isBusy = this.vaultService.isBusy;
  readonly passwordErrorStateMatcher = passwordMismatchErrorStateMatcher;

  readonly biometricSupported = signal(false);
  readonly biometricEnabled = signal(false);
  readonly showEnablePassword = signal(false);
  readonly showEnableConfirm = signal(false);
  readonly showChangeCurrent = signal(false);
  readonly showChangeNew = signal(false);
  readonly showChangeConfirm = signal(false);
  readonly showDisablePassword = signal(false);
  readonly showBiometricPassword = signal(false);

  readonly timeoutOptions: TimeoutOption[] = [
    { value: 0, labelKey: 'vault.timeout.never' },
    { value: 300, labelKey: 'vault.timeout.5m' },
    { value: 900, labelKey: 'vault.timeout.15m' },
    { value: 1800, labelKey: 'vault.timeout.30m' },
    { value: 3600, labelKey: 'vault.timeout.1h' },
  ];

  readonly enableForm = this.fb.group(
    {
      password: ['', [Validators.required]],
      confirmPassword: ['', [Validators.required]],
      timeoutSecs: [300],
      biometricUnlock: [false],
    },
    {
      validators: this.validatorRegistry.passwordMatchValidator('password', 'confirmPassword'),
    }
  );

  readonly biometricEnrollmentForm = this.fb.group({
    password: ['', [Validators.required]],
  });

  readonly changePasswordForm = this.fb.group(
    {
      currentPassword: ['', [Validators.required]],
      newPassword: ['', [Validators.required]],
      confirmPassword: ['', [Validators.required]],
    },
    {
      validators: this.validatorRegistry.passwordMatchValidator('newPassword', 'confirmPassword'),
    }
  );

  readonly disableForm = this.fb.group({
    password: ['', [Validators.required]],
  });

  ngOnInit(): void {
    this.refreshBiometric();
    void this.vaultService.checkVaultStatus().catch(() => {
      // Best-effort status refresh when opening vault modal
    });
  }

  private refreshBiometric(): void {
    this.biometricSupported.set(this.vaultService.supportsBiometricUnlock());
    this.biometricEnabled.set(this.vaultService.isBiometricUnlockEnabled());
  }

  close(): void {
    this.dialogRef.close();
  }

  async submitEnableVault(): Promise<void> {
    if (this.enableForm.invalid || this.isBusy()) {
      this.enableForm.markAllAsTouched();
      return;
    }

    const { password, timeoutSecs, biometricUnlock } = this.enableForm.value;
    if (!password) return;

    try {
      await this.vaultService.enableVault(password, timeoutSecs ?? 300);
      this.enableForm.reset({ timeoutSecs: 300, biometricUnlock: false });
      if (biometricUnlock && this.biometricSupported()) {
        try {
          await this.vaultService.enableBiometricUnlock(password);
          this.notificationService.showInfo(this.translate.instant('vault.biometric.enabled'));
        } catch (error) {
          this.notificationService.showWarning(this.translate.instant(biometricErrorKey(error)));
        }
      }
    } catch {
      // Error handled with notification
    } finally {
      this.refreshBiometric();
    }
  }

  async submitBiometricEnable(): Promise<void> {
    if (this.biometricEnrollmentForm.invalid || this.isBusy()) {
      this.biometricEnrollmentForm.markAllAsTouched();
      return;
    }
    const password = this.biometricEnrollmentForm.value.password;
    if (!password) return;

    try {
      await this.vaultService.verifyVaultPassword(password);
      await this.vaultService.enableBiometricUnlock(password);
      this.biometricEnrollmentForm.reset();
      this.notificationService.showInfo(this.translate.instant('vault.biometric.enabled'));
    } catch (error) {
      if (error instanceof BiometricUnlockError) {
        this.notificationService.showWarning(this.translate.instant(biometricErrorKey(error)));
      } else {
        this.notificationService.showError(this.backendTranslation.translateBackendMessage(error));
      }
    } finally {
      this.refreshBiometric();
    }
  }

  disableBiometric(): void {
    if (this.isBusy()) return;
    this.vaultService.disableBiometricUnlock();
    this.notificationService.showInfo(this.translate.instant('vault.biometric.disabled'));
    this.refreshBiometric();
  }

  async submitChangePassword(): Promise<void> {
    if (this.changePasswordForm.invalid || this.isBusy()) {
      this.changePasswordForm.markAllAsTouched();
      return;
    }

    const { currentPassword, newPassword } = this.changePasswordForm.value;
    if (!currentPassword || !newPassword) return;

    try {
      await this.vaultService.changeVaultPassword(currentPassword, newPassword);
      this.changePasswordForm.reset();
      const enrolled = await this.vaultService.reenrollBiometricUnlock(newPassword);
      if (!enrolled) {
        this.notificationService.showWarning(
          this.translate.instant('vault.biometric.errors.reenrollFailed')
        );
      }
    } catch {
      // Error handled with notification
    } finally {
      this.refreshBiometric();
    }
  }

  async submitDisableVault(): Promise<void> {
    if (this.disableForm.invalid || this.isBusy()) {
      this.disableForm.markAllAsTouched();
      return;
    }

    const password = this.disableForm.value.password;
    if (!password) return;

    try {
      await this.vaultService.disableVault(password);
      this.vaultService.disableBiometricUnlock();
      this.disableForm.reset();
    } catch {
      // Error handled with notification
    } finally {
      this.refreshBiometric();
    }
  }

  async onTimeoutChange(timeoutSecs: number): Promise<void> {
    if (this.isBusy()) return;
    try {
      await this.vaultService.setVaultLockTimeout(timeoutSecs);
    } catch {
      // Error handled with notification
    }
  }

  async lockNow(): Promise<void> {
    if (this.isBusy()) return;
    try {
      await this.vaultService.lockVault();
      this.close();
    } catch {
      // Error handled
    }
  }
}
