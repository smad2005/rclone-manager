package com.rclone.manager

import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.json.JSONObject

class VaultBiometricBridgeTest {
  @Test fun mapsCapabilityCodes() {
    assertEquals("available", VaultBiometricBridge.capabilityCodeToReason(BiometricManager.BIOMETRIC_SUCCESS))
    assertEquals("no_hardware", VaultBiometricBridge.capabilityCodeToReason(BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE))
    assertEquals("not_enrolled", VaultBiometricBridge.capabilityCodeToReason(BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED))
    assertEquals("unavailable", VaultBiometricBridge.capabilityCodeToReason(BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE))
    assertEquals("security_update", VaultBiometricBridge.capabilityCodeToReason(BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED))
    assertEquals("unavailable", VaultBiometricBridge.capabilityCodeToReason(-1))
  }

  @Test fun mapsAuthenticationErrorCodes() {
    assertEquals("cancelled", VaultBiometricBridge.errorCodeToReason(BiometricPrompt.ERROR_CANCELED))
    assertEquals("cancelled", VaultBiometricBridge.errorCodeToReason(BiometricPrompt.ERROR_USER_CANCELED))
    assertEquals("cancelled", VaultBiometricBridge.errorCodeToReason(BiometricPrompt.ERROR_NEGATIVE_BUTTON))
    assertEquals("lockout", VaultBiometricBridge.errorCodeToReason(BiometricPrompt.ERROR_LOCKOUT))
    assertEquals("lockout", VaultBiometricBridge.errorCodeToReason(BiometricPrompt.ERROR_LOCKOUT_PERMANENT))
    assertEquals("failed", VaultBiometricBridge.errorCodeToReason(BiometricPrompt.ERROR_HW_UNAVAILABLE))
  }

  @Test fun encodesResultDetailAsSafeJson() {
    val ok = JSONObject(VaultBiometricBridge.resultJson("unlock", "bio-123", true))
    assertEquals("unlock", ok.getString("operation"))
    assertEquals("bio-123", ok.getString("requestId"))
    assertEquals(true, ok.getBoolean("ok"))
    assertFalse(ok.has("reason"))

    val failed = JSONObject(VaultBiometricBridge.resultJson("enable", "bio-456", false, "invalidated"))
    assertEquals(false, failed.getBoolean("ok"))
    assertEquals("invalidated", failed.getString("reason"))
  }
}
