import BackgroundTasks
import ExpoModulesCore
import WebKit

// Keeps Impulse's work going after the person leaves the app, as far as iOS allows: a continued processing task
// (iOS 26 and later) that the person's own request started. iOS shows its progress in the system's own view, may slow
// it when the phone is busy, and asks the person whether to go on during long runs. When iOS ends it, "expired" tells
// the app to pause the work on its saved step. On older iOS nothing is started and work goes on while the app is open.
public class ImpulseBackgroundModule: Module {
  private var current: AnyObject?

  public func definition() -> ModuleDefinition {
    Name("ImpulseBackground")
    Events("expired")

    AsyncFunction("start") { (title: String, text: String) -> Bool in
      if #available(iOS 26.0, *) {
        return self.begin(title: title, text: text)
      }
      return false
    }

    AsyncFunction("update") { (text: String, done: Int, total: Int) in
      if #available(iOS 26.0, *), let task = self.current as? BGContinuedProcessingTask, total > 0 {
        task.progress.totalUnitCount = Int64(total)
        task.progress.completedUnitCount = Int64(min(max(done, 0), total))
      }
    }

    AsyncFunction("stop") {
      if #available(iOS 26.0, *), let task = self.current as? BGContinuedProcessingTask {
        task.setTaskCompleted(success: true)
      }
      self.current = nil
    }

    AsyncFunction("sleep") { (ms: Double, promise: Promise) in
      DispatchQueue.main.asyncAfter(deadline: .now() + max(ms, 0) / 1000) {
        promise.resolve(nil)
      }
    }

    // Erasing everything: the browser Impulse works in forgets every site's cookies and stored data, so no login is
    // left behind.
    AsyncFunction("forgetBrowser") { (promise: Promise) in
      DispatchQueue.main.async {
        let store = WKWebsiteDataStore.default()
        store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {
          promise.resolve(nil)
        }
      }
    }
  }

  @available(iOS 26.0, *)
  private func begin(title: String, text: String) -> Bool {
    if current != nil { return true }
    let id = "\(Bundle.main.bundleIdentifier ?? "you.impulse.app").work.\(UUID().uuidString)"
    let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: id, using: nil) { [weak self] task in
      guard let task = task as? BGContinuedProcessingTask else {
        task.setTaskCompleted(success: false)
        return
      }
      self?.current = task
      task.progress.totalUnitCount = 100
      task.expirationHandler = { [weak self] in
        self?.sendEvent("expired", [:])
        task.setTaskCompleted(success: false)
        self?.current = nil
      }
    }
    guard registered else { return false }
    let request = BGContinuedProcessingTaskRequest(identifier: id, title: title, subtitle: text)
    request.strategy = .queue
    do {
      try BGTaskScheduler.shared.submit(request)
      return true
    } catch {
      return false
    }
  }
}
