// Fixture: a subset of UIKit as the Swift clang importer synthesizes it (NS_SWIFT_UI_ACTOR classes become
// @MainActor; nested NS_ENUMs; a class property; an NSObject class with an `init(style:)`), for the main-thread promotion
// of `lith bindgen swift`.
import Foundation
import CoreGraphics

@available(iOS 2.0, *)
@MainActor open class UIDevice : NSObject {

    open class var current: UIDevice { get }

    open var name: String { get }

    open var systemVersion: String { get }

    open var identifierForVendor: UUID? { get }

    @available(iOS 3.0, *)
    open var isBatteryMonitoringEnabled: Bool

    @available(iOS 3.0, *)
    open var batteryState: UIDevice.BatteryState { get }

    @available(iOS 3.0, *)
    open var batteryLevel: Float { get }

    @available(iOS 4.2, *)
    open func playInputClick()
}

extension UIDevice {

    @available(iOS 3.0, *)
    public enum BatteryState : Int, @unchecked Sendable {

        case unknown = 0

        case unplugged = 1

        case charging = 2

        case full = 3
    }
}

@available(iOS 10.0, *)
@MainActor open class UIImpactFeedbackGenerator : UIFeedbackGenerator {

    public init(style: UIImpactFeedbackGenerator.FeedbackStyle)

    open func impactOccurred()

    @available(iOS 13.0, *)
    open func impactOccurred(intensity: CGFloat)
}

extension UIImpactFeedbackGenerator {

    public enum FeedbackStyle : Int, @unchecked Sendable {

        case light = 0

        case medium = 1

        case heavy = 2

        @available(iOS 13.0, *)
        case soft = 3

        @available(iOS 13.0, *)
        case rigid = 4
    }
}

@available(iOS 10.0, *)
@MainActor open class UIFeedbackGenerator : NSObject {

    open func prepare()
}
