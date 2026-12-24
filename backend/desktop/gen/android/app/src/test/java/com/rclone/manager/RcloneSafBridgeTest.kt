package com.rclone.manager

import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakePrefs : SharedPreferences {
  private val values = mutableMapOf<String, Any?>()

  override fun getAll(): MutableMap<String, *>? = values.toMutableMap()
  override fun getString(key: String, defValue: String?): String? = (values[key] as? String) ?: defValue
  @Suppress("UNCHECKED_CAST")
  override fun getStringSet(key: String, defValues: MutableSet<String>?): MutableSet<String>? =
    values[key] as? MutableSet<String> ?: defValues
  override fun getInt(key: String, defValue: Int): Int = (values[key] as? Int) ?: defValue
  override fun getLong(key: String, defValue: Long): Long = (values[key] as? Long) ?: defValue
  override fun getFloat(key: String, defValue: Float): Float = (values[key] as? Float) ?: defValue
  override fun getBoolean(key: String, defValue: Boolean): Boolean = (values[key] as? Boolean) ?: defValue
  override fun contains(key: String): Boolean = values.containsKey(key)
  override fun edit(): SharedPreferences.Editor = EditorImpl()
  override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener) {}
  override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener) {}

  private inner class EditorImpl : SharedPreferences.Editor {
    private val pending = mutableMapOf<String, Any?>()
    override fun putString(key: String, value: String?): SharedPreferences.Editor {
      pending[key] = value
      return this
    }
    override fun putStringSet(key: String, values: MutableSet<String>?): SharedPreferences.Editor {
      pending[key] = values
      return this
    }
    override fun putInt(key: String, value: Int): SharedPreferences.Editor {
      pending[key] = value
      return this
    }
    override fun putLong(key: String, value: Long): SharedPreferences.Editor {
      pending[key] = value
      return this
    }
    override fun putFloat(key: String, value: Float): SharedPreferences.Editor {
      pending[key] = value
      return this
    }
    override fun putBoolean(key: String, value: Boolean): SharedPreferences.Editor {
      pending[key] = value
      return this
    }
    override fun remove(key: String): SharedPreferences.Editor {
      pending.remove(key)
      return this
    }
    override fun clear(): SharedPreferences.Editor {
      pending.clear()
      return this
    }
    override fun commit(): Boolean {
      values.putAll(pending)
      return true
    }
    override fun apply() {
      values.putAll(pending)
    }
  }
}

class RcloneSafBridgeTest {
  @Test fun wrapsPlainQueries() {
    assertEquals("*holiday*", containsGlob("holiday"))
    assertEquals("*IMG 2024.jpg*", containsGlob("IMG 2024.jpg"))
  }

  @Test fun escapesGlobCharacters() {
    assertEquals("*a\\*b\\?c*", containsGlob("a*b?c"))
    assertEquals("*\\[draft\\] \\{v2\\}*", containsGlob("[draft] {v2}"))
    assertEquals("*back\\\\slash*", containsGlob("back\\slash"))
  }

  @Test fun joinsPathsOntoAnFs() {
    assertEquals("drive:docs/a", joinFs("drive:", "docs/a"))
    assertEquals("drive:base/docs", joinFs("drive:base", "docs"))
    assertEquals("nas:/", joinFs("nas:/", ""))
    assertEquals("nas:/srv", joinFs("nas:/", "srv"))
    assertEquals("drive:", joinFs("drive:", ""))
  }

  @Test fun namesSharedStorageAndSdCardsForTheSystem() {
    assertEquals("primary:", externalStorageDocumentId("/storage/emulated/0"))
    assertEquals("primary:", externalStorageDocumentId("/sdcard/"))
    assertEquals("primary:Download/My files", externalStorageDocumentId("/storage/emulated/0/Download/My files/"))
    assertEquals("1A2B-3C4D:Music", externalStorageDocumentId("/storage/1A2B-3C4D/Music"))
  }

  @Test fun otherPathsAreNotInSharedStorage() {
    assertNull(externalStorageDocumentId("/data/user/0/com.rclone.manager"))
    assertNull(externalStorageDocumentId("/sdcard2/x"))
    assertNull(externalStorageDocumentId("/storage/emulated"))
    assertNull(externalStorageDocumentId(""))
  }

  @Test fun persistsALazyVfsAsASafMount() {
    val arr = JSONArray(withPersistedLazyMount("[]", "drive:")!!)
    assertEquals(1, arr.length())
    assertEquals("drive:", arr.getJSONObject(0).getString("fs"))
    assertEquals("saf://drive", arr.getJSONObject(0).getString("mount_point"))
  }

  @Test fun keepsTheStoredSubdirectoryMountInsteadOfReplacingItWithTheWholeRemote() {
    assertNull(withPersistedLazyMount("""[{"fs":"drive:photos","mount_point":"saf://drive"}]""", "drive:"))
  }

  @Test fun appendsLazyMountsWithoutDuplicatingOtherRemotes() {
    val arr = JSONArray(withPersistedLazyMount("""[{"fs":"nas:","mount_point":"saf://nas"}]""", "drive:docs")!!)
    assertEquals(2, arr.length())
    assertEquals("drive:docs", arr.getJSONObject(1).getString("fs"))
    assertEquals("saf://drive", arr.getJSONObject(1).getString("mount_point"))
  }

  @Test fun ignoresLazyMountsWithoutARemoteName() {
    assertNull(withPersistedLazyMount("[]", "no-colon"))
    assertNull(withPersistedLazyMount("[]", ":only-path"))
    assertNull(withPersistedLazyMount("[]", "  :only-path"))
  }

  @Test fun replacesCorruptStoredMountsWithTheLazyMount() {
    val arr = JSONArray(withPersistedLazyMount("{not json", "drive:")!!)
    assertEquals(1, arr.length())
    assertEquals("saf://drive", arr.getJSONObject(0).getString("mount_point"))
  }

  @Test fun lazyVfsCreationPersistsTheSafLink() {
    val prefs = FakePrefs()
    RcloneSafBridge.safPrefsForTests = prefs
    RcloneSafBridge.updateMountedRemotes("[]")
    RcloneSafBridge.rpcForTests = { _, _ -> JSONObject().put("created_vfs", true).put("list", JSONArray()) }
    try {
      RcloneSafBridge.listDirectory("drive", "")
      val stored = JSONArray(prefs.getString("mounted_remotes", "[]")!!)
      assertEquals(1, stored.length())
      assertEquals("drive:", stored.getJSONObject(0).getString("fs"))
      assertEquals("saf://drive", stored.getJSONObject(0).getString("mount_point"))
    } finally {
      RcloneSafBridge.rpcForTests = null
      RcloneSafBridge.safPrefsForTests = null
    }
  }

  @Test fun existingSafMountIsNotReplacedByAWholeRemoteLink() {
    val prefs = FakePrefs()
    RcloneSafBridge.safPrefsForTests = prefs
    RcloneSafBridge.updateMountedRemotes("""[{"fs":"drive:photos","mount_point":"saf://drive"}]""")
    RcloneSafBridge.rpcForTests = { _, params ->
      assertEquals("drive:photos", params.getString("fs"))
      JSONObject().put("created_vfs", true).put("list", JSONArray())
    }
    try {
      RcloneSafBridge.listDirectory("drive", "")
      val stored = JSONArray(prefs.getString("mounted_remotes", "[]")!!)
      assertEquals(1, stored.length())
      assertEquals("drive:photos", stored.getJSONObject(0).getString("fs"))
    } finally {
      RcloneSafBridge.rpcForTests = null
      RcloneSafBridge.safPrefsForTests = null
    }
  }

  @Test fun tellsRemoteFsFromLocalPaths() {
    assertTrue(isRemoteFs("drive:"))
    assertTrue(isRemoteFs("s3:bucket/path"))
    assertFalse(isRemoteFs("/data/user/0/app/cache"))
    assertFalse(isRemoteFs(""))
    assertFalse(isRemoteFs(":missing-name"))
  }

  @Test fun sumsTransferSpeedsByNetworkDirection() {
    val stats = JSONObject().put(
      "transferring",
      JSONArray()
        .put(JSONObject().put("srcFs", "/cache").put("dstFs", "drive:").put("speedAvg", 1000.0).put("speed", 900.0))
        .put(JSONObject().put("srcFs", "s3:bucket").put("speedAvg", 400.0))
        .put(JSONObject().put("srcFs", "s3:bucket").put("dstFs", "drive:").put("speedAvg", 300.0))
    )
    val speeds = parseTransferSpeeds(stats)
    assertEquals(1300.0, speeds.uploadBytesPerSecond, 0.001)
    assertEquals(700.0, speeds.downloadBytesPerSecond, 0.001)
  }

  @Test fun fallsBackToAverageSpeedWhenCurrentSpeedIsMissing() {
    val stats = JSONObject().put(
      "transferring",
      JSONArray()
        .put(JSONObject().put("srcFs", "drive:").put("dstFs", "/local").put("speed", 250.0))
        .put(JSONObject().put("srcFs", "drive:").put("dstFs", "/local").put("speedAvg", 0.0).put("speed", 150.0))
    )
    val speeds = parseTransferSpeeds(stats)
    assertEquals(0.0, speeds.uploadBytesPerSecond, 0.001)
    assertEquals(400.0, speeds.downloadBytesPerSecond, 0.001)
  }

  @Test fun ignoresLocalTransfersAndInvalidSpeeds() {
    val stats = JSONObject().put(
      "transferring",
      JSONArray()
        .put(JSONObject().put("srcFs", "/cache").put("dstFs", "/other").put("speedAvg", 50.0))
        .put(JSONObject().put("srcFs", "drive:").put("dstFs", "drive2:").put("speedAvg", -5.0))
        .put("not-an-object")
    )
    val speeds = parseTransferSpeeds(stats)
    assertEquals(0.0, speeds.uploadBytesPerSecond, 0.001)
    assertEquals(0.0, speeds.downloadBytesPerSecond, 0.001)
  }

  @Test fun emptyStatsHaveNoTransferSpeed() {
    val speeds = parseTransferSpeeds(JSONObject())
    assertEquals(0.0, speeds.uploadBytesPerSecond, 0.001)
    assertEquals(0.0, speeds.downloadBytesPerSecond, 0.001)
  }
}
