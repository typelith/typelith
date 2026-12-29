// Fixture: a subset of LocalAuthentication as the Swift clang importer synthesizes it from the SDK's Objective-C
// headers and .apinotes (Xcode's generated interface / `swift-synthesize-interface`): unqualified types, NSObject classes,
// NS_ENUMs, an NSError** out-parameter, and a completion-handler method next to the async form the importer derives.
import Foundation
import Security

@available(iOS 8.0, *)
public enum LAPolicy : Int, @unchecked Sendable {

    @available(iOS 8.0, *)
    case deviceOwnerAuthenticationWithBiometrics = 1

    @available(iOS 9.0, *)
    case deviceOwnerAuthentication = 2
}

@available(iOS 11.0, *)
public enum LABiometryType : Int, @unchecked Sendable {

    case none = 0

    case touchID = 1

    case faceID = 2

    @available(iOS 17.0, *)
    case opticID = 4
}

@available(iOS 8.0, *)
open class LAContext : NSObject {

    open func canEvaluatePolicy(_ policy: LAPolicy, error: NSErrorPointer) -> Bool

    open func evaluatePolicy(_ policy: LAPolicy, localizedReason: String, reply: @escaping @Sendable (Bool, (any Error)?) -> Void)

    open func evaluatePolicy(_ policy: LAPolicy, localizedReason: String) async throws -> Bool

    @available(iOS 9.0, *)
    open func invalidate()

    @available(iOS 9.0, *)
    open var evaluatedPolicyDomainState: Data? { get }

    @available(iOS 8.0, *)
    open var localizedFallbackTitle: String?

    @available(iOS 10.0, *)
    open var localizedCancelTitle: String?

    @available(iOS 9.0, *)
    open var touchIDAuthenticationAllowableReuseDuration: TimeInterval

    @available(iOS 11.0, *)
    open var biometryType: LABiometryType { get }

    public init()
}
