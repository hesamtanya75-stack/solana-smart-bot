// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "SolanaSmartBot",
    platforms: [.macOS(.v13)],
    products: [
        .library(name: "SolanaSmartBotCore", targets: ["SolanaSmartBotCore"])
    ],
    targets: [
        .target(
            name: "SolanaSmartBotCore",
            path: "SolanaSmartBot",
            exclude: [
                "Info.plist",
                "SolanaSmartBotApp.swift",
                "Views.swift"
            ],
            sources: [
                "APIClient.swift",
                "KeychainStore.swift",
                "SessionStore.swift"
            ]
        ),
        .testTarget(
            name: "SolanaSmartBotCoreTests",
            dependencies: ["SolanaSmartBotCore"],
            path: "Tests/SolanaSmartBotCoreTests"
        )
    ]
)
