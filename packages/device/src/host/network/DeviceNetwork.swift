import Foundation
import Network

// The handler property and its queue stay together. Bindgen can pass a closure as an argument.
public final class PathUpdates {
    private let monitor = NWPathMonitor()

    public init(_ changed: @escaping (PathInfo) -> Void) {
        monitor.pathUpdateHandler = { path in changed(PathInfo(path)) }
        monitor.start(queue: DispatchQueue(label: "device.network"))
    }

    deinit { monitor.cancel() }
}

public struct PathInfo {
    public let status: String
    public let isExpensive: Bool
    public let isConstrained: Bool
    public let firstInterface: String?
    public let gateways: [String]

    init(_ path: NWPath) {
        switch path.status {
        case .satisfied: status = "satisfied"
        case .unsatisfied: status = "unsatisfied"
        case .requiresConnection: status = "requiresConnection"
        @unknown default: status = "unknown"
        }
        isExpensive = path.isExpensive
        isConstrained = path.isConstrained
        firstInterface = path.availableInterfaces.first?.name
        gateways = path.gateways.map(gatewayKey)
    }
}

// Use the address itself even when the framework redacts it in debug descriptions.
private func gatewayKey(_ endpoint: NWEndpoint) -> String {
    if case .hostPort(let host, let port) = endpoint {
        let address: String
        switch host {
        case .ipv4(let ip): address = ip.rawValue.base64EncodedString()
        case .ipv6(let ip): address = ip.rawValue.base64EncodedString()
        case .name(let name, _): address = name
        @unknown default: return String(reflecting: endpoint)
        }
        return "\(address):\(port.rawValue)"
    }
    return String(reflecting: endpoint)
}
