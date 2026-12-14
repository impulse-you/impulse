package you.impulse.background

import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.WebStorage
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Keeps Impulse's work going with the phone locked: a foreground service with an ongoing notification (WorkService)
// keeps the app's process, its web view and its model running. Waits are done here too, because React Native's own
// timers stop firing while the app is in the background on Android.
class ImpulseBackgroundModule : Module() {
  private val main = Handler(Looper.getMainLooper())

  override fun definition() = ModuleDefinition {
    Name("ImpulseBackground")
    Events("expired")

    AsyncFunction("start") { title: String, text: String ->
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      val intent = Intent(ctx, WorkService::class.java).putExtra(WorkService.TITLE, title).putExtra(WorkService.TEXT, text)
      try {
        ContextCompat.startForegroundService(ctx, intent)
        true
      } catch (e: Exception) {
        // Android refuses a foreground service started from the background: the work goes on while the app is open.
        false
      }
    }

    AsyncFunction("update") { text: String, done: Int, total: Int ->
      val ctx = appContext.reactContext ?: return@AsyncFunction Unit
      if (!WorkService.running) return@AsyncFunction Unit
      val intent = Intent(ctx, WorkService::class.java).putExtra(WorkService.TEXT, text).putExtra(WorkService.DONE, done).putExtra(WorkService.TOTAL, total)
      try {
        ctx.startService(intent)
      } catch (e: Exception) {
        // Nothing to update once the service has gone.
      }
      Unit
    }

    AsyncFunction("stop") {
      val ctx = appContext.reactContext ?: return@AsyncFunction Unit
      ctx.stopService(Intent(ctx, WorkService::class.java))
      Unit
    }

    AsyncFunction("sleep") { ms: Double, promise: Promise ->
      main.postDelayed({ promise.resolve(null) }, ms.toLong().coerceAtLeast(0))
    }

    // Erasing everything: the browser Impulse works in forgets every site's cookies and stored data, so no login is
    // left behind. Done on the main thread, where Android's web view keeps them.
    AsyncFunction("forgetBrowser") { promise: Promise ->
      main.post {
        WebStorage.getInstance().deleteAllData()
        CookieManager.getInstance().removeAllCookies { CookieManager.getInstance().flush(); promise.resolve(null) }
      }
    }
  }
}
