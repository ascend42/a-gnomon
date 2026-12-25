// swift-tools-version:5.9
// The Swift side of gnomon-app:v1 (CryptoKit only). See ../README.md. Built and tested by scripts/swift-test.mjs on macOS.
import PackageDescription

let package = Package(
    name: "GnomonApp",
    platforms: [.macOS(.v13)],
    products: [
        .library(name: "GnomonAppChannel", targets: ["GnomonAppChannel"]),
        .executable(name: "gnomon-app-peer", targets: ["gnomon-app-peer"]),
    ],
    targets: [
        .target(name: "GnomonAppChannel", path: "Sources/GnomonAppChannel"),
        .executableTarget(name: "gnomon-app-peer", dependencies: ["GnomonAppChannel"], path: "Sources/gnomon-app-peer"),
        .testTarget(name: "GnomonAppChannelTests", dependencies: ["GnomonAppChannel"], path: "Tests/GnomonAppChannelTests"),
    ]
)
