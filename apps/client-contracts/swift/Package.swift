// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ImbraClientContracts",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "ImbraClientContracts", targets: ["ImbraClientContracts"]),
        .executable(name: "conformance-runner", targets: ["ConformanceRunner"])
    ],
    targets: [
        .target(name: "ImbraClientContracts", resources: [.process("Resources")]),
        .executableTarget(
            name: "ConformanceRunner",
            dependencies: ["ImbraClientContracts"]
        ),
        .testTarget(
            name: "ImbraClientContractsTests",
            dependencies: ["ImbraClientContracts"]
        )
    ]
)
