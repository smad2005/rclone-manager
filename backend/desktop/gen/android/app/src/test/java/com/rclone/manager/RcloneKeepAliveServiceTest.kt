package com.rclone.manager

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RcloneKeepAliveServiceTest {
  @Test fun idleKeepAliveAndMountsLetTheDeviceSleep() {
    assertFalse(needsWakeLocks(jobs = 0, serves = 0, watchPending = false, documentWork = false))
  }

  @Test fun anyRunningWorkKeepsTheDeviceAwake() {
    assertTrue(needsWakeLocks(jobs = 1, serves = 0, watchPending = false, documentWork = false))
    assertTrue(needsWakeLocks(jobs = 0, serves = 2, watchPending = false, documentWork = false))
    assertTrue(needsWakeLocks(jobs = 0, serves = 0, watchPending = true, documentWork = false))
    assertTrue(needsWakeLocks(jobs = 0, serves = 0, watchPending = false, documentWork = true))
  }

  private fun lines(jobs: Int, serves: Int) =
    interruptedWorkLines(jobs, serves, { "jobs $it" }, { "serves $it" }, "autostart")

  @Test fun nothingLostMeansNoNotice() {
    assertEquals(emptyList<String>(), lines(0, 0))
  }

  @Test fun jobsAloneNeedNoAutostartNote() {
    assertEquals(listOf("jobs 3"), lines(3, 0))
  }

  @Test fun stoppedServersMentionTheirAutostart() {
    assertEquals(listOf("serves 1", "autostart"), lines(0, 1))
    assertEquals(listOf("jobs 2", "serves 1", "autostart"), lines(2, 1))
  }

  @Test fun theStatusChipShowsHowFarJobsAreWhenThatIsKnown() {
    assertEquals("42%", statusChipText(working = true, percent = 42, active = 3))
    assertEquals("0%", statusChipText(working = true, percent = 0, active = 1))
    // rclone does not know the size yet: the number of running items, as before.
    assertEquals("3", statusChipText(working = true, percent = -1, active = 3))
    // Only mounts or servers run.
    assertEquals("2", statusChipText(working = false, percent = 50, active = 2))
    assertEquals(null, statusChipText(working = false, percent = -1, active = 0))
  }

  @Test fun formatsTransferSpeedsInBinaryUnits() {
    assertEquals("0 B/s", formatTransferSpeed(0.0))
    assertEquals("512 B/s", formatTransferSpeed(512.0))
    assertEquals("1.0 KB/s", formatTransferSpeed(1024.0))
    assertEquals("12.4 MB/s", formatTransferSpeed(12.4 * 1024.0 * 1024.0))
    assertEquals("1.5 GB/s", formatTransferSpeed(1.5 * 1024.0 * 1024.0 * 1024.0))
    assertEquals("0 B/s", formatTransferSpeed(Double.NaN))
  }

  @Test fun buildsSpeedLineOnlyForMovingDirections() {
    assertEquals("↑ 1.0 KB/s · ↓ 2.0 KB/s", transferSpeedLine(1024.0, 2048.0))
    assertEquals("↑ 1.0 KB/s", transferSpeedLine(1024.0, 0.0))
    assertEquals("↓ 2.0 KB/s", transferSpeedLine(0.0, 2048.0))
    assertEquals("", transferSpeedLine(0.0, 0.0))
    assertEquals("", transferSpeedLine(Double.NaN, -1.0))
  }

  private fun notificationState(text: String = "Mounts: 1") =
    NotificationState(title = "RClone Manager", text = text, jobs = 0, active = 1)

  @Test fun storesNotificationStateWhileServiceStarts() {
    val decision = decideNotificationUpdate(
      lastState = null,
      nextState = notificationState(),
      serviceRunning = false,
      lastUpdateTime = 0L,
      now = 1000L,
      minIntervalMs = 2000L
    )
    assertEquals(NotificationUpdateMode.STORE, decision.mode)
  }

  @Test fun unchangedNotificationIsNotPublished() {
    val state = notificationState()
    val decision = decideNotificationUpdate(
      lastState = state,
      nextState = state,
      serviceRunning = true,
      lastUpdateTime = 9000L,
      now = 10000L,
      minIntervalMs = 2000L
    )
    assertEquals(NotificationUpdateMode.NONE, decision.mode)
  }

  @Test fun firstAndDueUpdatesPublishImmediately() {
    val first = decideNotificationUpdate(
      lastState = null,
      nextState = notificationState(),
      serviceRunning = true,
      lastUpdateTime = 0L,
      now = 1000L,
      minIntervalMs = 2000L
    )
    assertEquals(NotificationUpdateMode.PUBLISH, first.mode)
    val due = decideNotificationUpdate(
      lastState = notificationState("Mounts: 1"),
      nextState = notificationState("Mounts: 2"),
      serviceRunning = true,
      lastUpdateTime = 1000L,
      now = 3000L,
      minIntervalMs = 2000L
    )
    assertEquals(NotificationUpdateMode.PUBLISH, due.mode)
  }

  @Test fun updatesInsideThrottleWaitForTheRemainingInterval() {
    val decision = decideNotificationUpdate(
      lastState = notificationState("Mounts: 1"),
      nextState = notificationState("Mounts: 2"),
      serviceRunning = true,
      lastUpdateTime = 1000L,
      now = 2500L,
      minIntervalMs = 2000L
    )
    assertEquals(NotificationUpdateMode.DELAY, decision.mode)
    assertEquals(500L, decision.delayMs)
  }

  @Test fun activeWorkUsesWorkTextAndIdleUsesIdleText() {
    assertEquals(
      "Mounts: 1",
      notificationTextForCounts(active = 1, workText = "Mounts: 1", idleText = "Running in background")
    )
    assertEquals(
      "Running in background",
      notificationTextForCounts(active = 0, workText = "", idleText = "Running in background")
    )
  }

  @Test fun activeMountsNeverFallBackToIdleTextBeforeStateArrives() {
    assertEquals(
      "Mounts: 1",
      notificationTextWithoutState(
        hasDocumentWork = false,
        mounts = 1,
        mountsText = "Mounts: 1",
        documentText = "Files are open in another app",
        idleText = "Running in background"
      )
    )
    assertEquals(
      "Files are open in another app",
      notificationTextWithoutState(
        hasDocumentWork = true,
        mounts = 1,
        mountsText = "Mounts: 1",
        documentText = "Files are open in another app",
        idleText = "Running in background"
      )
    )
    assertEquals(
      "Running in background",
      notificationTextWithoutState(
        hasDocumentWork = false,
        mounts = 0,
        mountsText = "",
        documentText = "Files are open in another app",
        idleText = "Running in background"
      )
    )
  }
}
