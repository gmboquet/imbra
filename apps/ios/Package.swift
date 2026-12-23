// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ImbraMobile",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "ImbraMobile", targets: ["ImbraMobile"])
    ],
    dependencies: [
        .package(name: "ImbraClientContracts", path: "../client-contracts/swift")
    ],
    targets: [
        .target(
            name: "ImbraMobile",
            dependencies: [
                .product(
                    name: "ImbraClientContracts",
                    package: "ImbraClientContracts"
                )
            ]
        ),
        .testTarget(
            name: "ImbraMobileTests",
            dependencies: ["ImbraMobile"],
            resources: [.copy("Fixtures")]
        )
    ]
)
