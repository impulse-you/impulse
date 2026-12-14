package you.impulse.background

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

// The foreground service: one ongoing, quiet notification while Impulse works ("Impulse is working", what it is on,
// how far it has got), a tap on which opens the app. It holds a partial wake lock, so the work goes on with the screen
// off, renewed as the work reports progress and let go when the work ends.
class WorkService : Service() {
  companion object {
    const val TITLE = "title"
    const val TEXT = "text"
    const val DONE = "done"
    const val TOTAL = "total"
    private const val CHANNEL = "work"
    private const val ID = 4207
    /** The longest the screen-off lock is held without a word of progress: a stuck task cannot drain the battery. */
    private const val HOLD_MS = 10 * 60 * 1000L
    @Volatile var running = false
  }

  private var title = "Impulse is working"
  private var text = ""
  private var lock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    intent?.getStringExtra(TITLE)?.let { title = it }
    intent?.getStringExtra(TEXT)?.let { text = it }
    val done = intent?.getIntExtra(DONE, -1) ?: -1
    val total = intent?.getIntExtra(TOTAL, -1) ?: -1
    val n = notification(done, total)
    if (!running) {
      ServiceCompat.startForeground(this, ID, n, if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0)
      running = true
    } else {
      (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(ID, n)
    }
    hold()
    return START_NOT_STICKY
  }

  private fun hold() {
    val l = lock ?: (getSystemService(POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "impulse:work").also {
      it.setReferenceCounted(false)
      lock = it
    }
    l.acquire(HOLD_MS)
  }

  private fun notification(done: Int, total: Int): Notification {
    val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(CHANNEL) == null) {
      manager.createNotificationChannel(NotificationChannel(CHANNEL, "Work in progress", NotificationManager.IMPORTANCE_LOW))
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    return NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(text)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .apply { if (total > 0 && done >= 0) setProgress(total, done.coerceAtMost(total), false) }
      .apply { if (open != null) setContentIntent(open) }
      .build()
  }

  override fun onDestroy() {
    running = false
    lock?.let { if (it.isHeld) it.release() }
    lock = null
    super.onDestroy()
  }
}
