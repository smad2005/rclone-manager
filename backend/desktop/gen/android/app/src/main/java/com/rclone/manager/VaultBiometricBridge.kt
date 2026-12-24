package com.rclone.manager

import android.content.Context
import android.content.SharedPreferences
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import java.security.InvalidKeyException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/**
 * Android-only biometric unlock for the configuration Vault.
 *
 * The master password is encrypted with an Android Keystore AES-256-GCM key whose use requires
 * a BIOMETRIC_STRONG authentication for every operation and is invalidated when biometrics change.
 * Neither the key nor the plaintext password ever leaves the device; the key is not backed up.
 * The vault itself stays password-based on every platform — this bridge only stores a biometric-
 * protected copy of the master password so the page can call the existing unlock command.
 */
internal object VaultBiometricBridge {
  const val PREFS_NAME = "vault_biometric"
  const val KEY_ALIAS = "rclone_manager_vault_biometric"
  private const val PREF_IV = "iv"
  private const val PREF_CIPHERTEXT = "ciphertext"
  private const val PREF_ENABLED = "enabled"
  private const val PREF_PROMPT_DECLINED = "prompt_declined"
  private const val TRANSFORMATION =
    KeyProperties.KEY_ALGORITHM_AES + "/" + KeyProperties.BLOCK_MODE_GCM + "/" +
      KeyProperties.ENCRYPTION_PADDING_NONE
  private const val GCM_TAG_BITS = 128

  private var activeOperation: String? = null
  private var activeRequestId: String? = null
  private var prompt: BiometricPrompt? = null
  private var pendingPassword: CharArray? = null

  internal fun capabilityCodeToReason(code: Int): String =
    when (code) {
      BiometricManager.BIOMETRIC_SUCCESS -> "available"
      BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> "no_hardware"
      BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "not_enrolled"
      BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED -> "security_update"
      else -> "unavailable"
    }

  internal fun errorCodeToReason(code: Int): String =
    when (code) {
      BiometricPrompt.ERROR_CANCELED,
      BiometricPrompt.ERROR_USER_CANCELED,
      BiometricPrompt.ERROR_NEGATIVE_BUTTON -> "cancelled"
      BiometricPrompt.ERROR_LOCKOUT,
      BiometricPrompt.ERROR_LOCKOUT_PERMANENT -> "lockout"
      else -> "failed"
    }

  internal fun resultJson(
    operation: String,
    requestId: String,
    ok: Boolean,
    reason: String? = null
  ): String {
    val json = JSONObject()
    json.put("operation", operation)
    json.put("requestId", requestId)
    json.put("ok", ok)
    if (reason != null) json.put("reason", reason)
    return json.toString()
  }

  private fun keystore(): KeyStore =
    KeyStore.getInstance("AndroidKeyStore").also { it.load(null) }

  private fun prefs(context: Context): SharedPreferences =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  fun capability(context: Context): String =
    try {
      capabilityCodeToReason(BiometricManager.from(context).canAuthenticate(BIOMETRIC_STRONG))
    } catch (e: Exception) {
      "unavailable"
    }

  fun isEnabled(context: Context): Boolean =
    try {
      prefs(context).getBoolean(PREF_ENABLED, false) &&
        prefs(context).getString(PREF_IV, null) != null &&
        prefs(context).getString(PREF_CIPHERTEXT, null) != null &&
        keystore().containsAlias(KEY_ALIAS)
    } catch (e: Exception) {
      false
    }

  fun isPromptDeclined(context: Context): Boolean =
    prefs(context).getBoolean(PREF_PROMPT_DECLINED, false)

  fun setPromptDeclined(context: Context, declined: Boolean) {
    prefs(context).edit().putBoolean(PREF_PROMPT_DECLINED, declined).apply()
  }

  /** Removes the key, the encrypted password, and the declined flag. */
  fun clear(context: Context) {
    pendingPassword?.fill('\u0000')
    pendingPassword = null
    try {
      keystore().deleteEntry(KEY_ALIAS)
    } catch (e: Exception) {
      Logger.error("VaultBiometricBridge: cannot delete key: ${e.message}")
    }
    prefs(context).edit()
      .remove(PREF_ENABLED)
      .remove(PREF_IV)
      .remove(PREF_CIPHERTEXT)
      .remove(PREF_PROMPT_DECLINED)
      .apply()
  }

  /** Hands the decrypted password to the page once; the transient copy is cleared immediately. */
  fun consumePassword(): String {
    val chars = pendingPassword ?: return ""
    pendingPassword = null
    val password = String(chars)
    chars.fill('\u0000')
    return password
  }

  /** Cancels an in-flight prompt when the activity is destroyed, so the page never hangs. */
  fun cancel(activity: MainActivity) {
    val operation = activeOperation ?: return
    val requestId = activeRequestId ?: return
    try {
      prompt?.cancelAuthentication()
    } catch (e: Exception) {
      Logger.error("VaultBiometricBridge: cannot cancel authentication: ${e.message}")
    }
    pendingPassword?.fill('\u0000')
    pendingPassword = null
    finish(activity, operation, requestId, false, "cancelled")
  }

  fun enable(activity: MainActivity, password: String, requestId: String) {
    activity.runOnUiThread {
      if (!begin(activity, "enable", requestId)) return@runOnUiThread
      val reason = capability(activity.applicationContext)
      if (reason != "available") {
        finish(activity, "enable", requestId, false, reason)
        return@runOnUiThread
      }
      try {
        val key = generateKey()
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        authenticate(activity, "enable", requestId, cipher) { result ->
          val encryptCipher = result.cryptoObject?.cipher
            ?: throw InvalidKeyException("Missing cipher")
          var bytes = password.toByteArray(Charsets.UTF_8)
          try {
            val encrypted = encryptCipher.doFinal(bytes)
            val prefs = prefs(activity.applicationContext)
            prefs.edit()
              .putString(PREF_IV, Base64.encodeToString(encryptCipher.iv, Base64.NO_WRAP))
              .putString(PREF_CIPHERTEXT, Base64.encodeToString(encrypted, Base64.NO_WRAP))
              .putBoolean(PREF_ENABLED, true)
              .remove(PREF_PROMPT_DECLINED)
              .apply()
            finish(activity, "enable", requestId, true)
          } finally {
            bytes.fill(0)
          }
        }
      } catch (e: Exception) {
        try {
          keystore().deleteEntry(KEY_ALIAS)
        } catch (cleanupError: Exception) {
          Logger.error("VaultBiometricBridge: cannot delete key: ${cleanupError.message}")
        }
        finish(activity, "enable", requestId, false, "unavailable")
      }
    }
  }

  fun unlock(activity: MainActivity, requestId: String) {
    activity.runOnUiThread {
      if (!begin(activity, "unlock", requestId)) return@runOnUiThread
      val context = activity.applicationContext
      val prefs = prefs(context)
      val iv = prefs.getString(PREF_IV, null)
      val encoded = prefs.getString(PREF_CIPHERTEXT, null)
      if (!isEnabled(context) || iv == null || encoded == null) {
        clear(context)
        finish(activity, "unlock", requestId, false, "invalidated")
        return@runOnUiThread
      }
      try {
        val key = keystore().getKey(KEY_ALIAS, null) as? SecretKey
          ?: throw InvalidKeyException("Missing key")
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(
          Cipher.DECRYPT_MODE,
          key,
          GCMParameterSpec(GCM_TAG_BITS, Base64.decode(iv, Base64.NO_WRAP))
        )
        authenticate(activity, "unlock", requestId, cipher) { result ->
          val decryptCipher = result.cryptoObject?.cipher
            ?: throw InvalidKeyException("Missing cipher")
          var bytes = decryptCipher.doFinal(Base64.decode(encoded, Base64.NO_WRAP))
          try {
            pendingPassword = String(bytes, Charsets.UTF_8).toCharArray()
          } finally {
            bytes.fill(0)
          }
          finish(activity, "unlock", requestId, true)
        }
      } catch (e: InvalidKeyException) {
        // Includes KeyPermanentlyInvalidatedException after a biometric enrollment change.
        clear(context)
        finish(activity, "unlock", requestId, false, "invalidated")
      } catch (e: Exception) {
        clear(context)
        finish(activity, "unlock", requestId, false, "unavailable")
      }
    }
  }

  private fun begin(activity: MainActivity, operation: String, requestId: String): Boolean {
    if (activeOperation != null) {
      activity.dispatchVaultBiometricResult(resultJson(operation, requestId, false, "busy"))
      return false
    }
    activeOperation = operation
    activeRequestId = requestId
    return true
  }

  private fun finish(
    activity: MainActivity,
    operation: String,
    requestId: String,
    ok: Boolean,
    reason: String? = null
  ) {
    activeOperation = null
    activeRequestId = null
    prompt = null
    activity.dispatchVaultBiometricResult(resultJson(operation, requestId, ok, reason))
  }

  private fun generateKey(): SecretKey {
    val spec = KeyGenParameterSpec.Builder(
      KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setUserAuthenticationRequired(true)
      .setInvalidatedByBiometricEnrollment(true)
    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
      spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
    } else {
      spec.setUserAuthenticationValidityDurationSeconds(-1)
    }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(spec.build())
    return generator.generateKey()
  }

  private fun authenticate(
    activity: MainActivity,
    operation: String,
    requestId: String,
    cipher: Cipher,
    onSuccess: (BiometricPrompt.AuthenticationResult) -> Unit
  ) {
    val callback = object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
        try {
          onSuccess(result)
        } catch (e: InvalidKeyException) {
          clear(activity)
          finish(activity, operation, requestId, false, "invalidated")
        } catch (e: Exception) {
          finish(activity, operation, requestId, false, "failed")
        }
      }

      override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
        if (operation == "enable") {
          try {
            keystore().deleteEntry(KEY_ALIAS)
          } catch (e: Exception) {
            Logger.error("VaultBiometricBridge: cannot delete key: ${e.message}")
          }
        }
        finish(activity, operation, requestId, false, errorCodeToReason(errorCode))
      }
    }
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle(activity.getString(R.string.vault_biometric_title))
      .setSubtitle(activity.getString(R.string.vault_biometric_subtitle))
      .setAllowedAuthenticators(BIOMETRIC_STRONG)
      .setNegativeButtonText(activity.getString(R.string.vault_biometric_cancel))
      .build()
    prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback)
    prompt?.authenticate(info, BiometricPrompt.CryptoObject(cipher))
  }
}
