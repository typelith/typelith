import Foundation

// In-process notifications exercise both observer lifetimes without changing system preferences.
@main struct Observers {
  static func main() throws {
    let center = NotificationCenter.default
    var changes = 0
    var launches = 0
    let batch = ["example:hello", "file:///a%20b"]
    let take = center.addObserver(forName: Notification.Name("LapisTakeLaunches"), object: nil, queue: nil) { note in
      (note.object as! NSMutableArray).add(batch)
    }
    defer { center.removeObserver(take) }
    let available = Notification.Name("LapisLaunchAvailable")
    func notify() {
      center.post(name: NSLocale.currentLocaleDidChangeNotification, object: nil)
      center.post(name: NSNotification.Name.NSSystemTimeZoneDidChange, object: nil)
      center.post(name: available, object: nil)
    }
    do {
      let locale = LocaleObserver { changes += 1 }
      let launch = LaunchObserver { launches += 1 }
      withExtendedLifetime((locale, launch)) { notify() }
      precondition(changes == 2 && launches == 1)
      let batches = try launch.take()
      precondition(batches == [batch])
    }
    notify()
    precondition(changes == 2 && launches == 1)
  }
}
