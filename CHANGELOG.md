# Changelog

## [0.2.1](https://github.com/pzyyll/langnext-app/compare/v0.2.0...v0.2.1) (2026-12-08)


### Features

* **update:** enable signed in-app updates: the app reads `latest.json` from the newest GitHub release, checks it with the packaged public key, and installs the platform archive on restart or quit

### Build System

* name the Windows release assets after their version and sign the update manifest in the release job

## [0.2.0](https://github.com/pzyyll/langnext-app/compare/v0.1.1...v0.2.0) (2026-12-08)


### Features

* **macos:** pick dictionary files with the system panel ([62dc076](https://github.com/pzyyll/langnext-app/commit/62dc076e921f4f08b834cce6f20df78135681f95))
* **macos:** run local OCR and sentence alignment on Intel Macs ([e09a646](https://github.com/pzyyll/langnext-app/commit/e09a6469a9b39a9b6052aca0d65cc8db3bf0194b))
* **macos:** show sentence alignment where the model runs ([5dfd22d](https://github.com/pzyyll/langnext-app/commit/5dfd22dc3dcb6048326f278cb195df2564f92290))
* **settings:** show every macOS permission with its state ([ab3c8e7](https://github.com/pzyyll/langnext-app/commit/ab3c8e7e489bfccfda15a7b3f6aca56861b84703))
* **updater:** add Check for Updates menu entry ([e660d2f](https://github.com/pzyyll/langnext-app/commit/e660d2f4c66637676b4c13007c0e8568614a32d5))


### Bug Fixes

* **build:** link the Clang runtime for Apple Silicon ONNX Runtime ([87e1946](https://github.com/pzyyll/langnext-app/commit/87e19461bdb0357e1202a35a01b256f6b225115b))
* **macos:** capture the rectangle the window server reports ([e871968](https://github.com/pzyyll/langnext-app/commit/e8719686cbf5592fefb5a0bac46f05f278ca0248))
* **macos:** capture the screen after the selection surface closes ([bdf4941](https://github.com/pzyyll/langnext-app/commit/bdf494190d33668ffd3eae81b40c56d5ec809a73))
* **macos:** dim the selection surface with a valid color ([a36d027](https://github.com/pzyyll/langnext-app/commit/a36d02711ac4bf8e7c666c3f575bf8a1f3470881))
* **macos:** end the selection where the button is released ([9de9782](https://github.com/pzyyll/langnext-app/commit/9de9782ea4fcfe27c7cd7e25c42525e079421b0e))
* **macos:** gate PaddleOCR and alignment on the host architecture ([f94838f](https://github.com/pzyyll/langnext-app/commit/f94838f3a3efc63df2b368a7d9e86d9d7eb731e4))
* **macos:** grant the overlay windows the selection surface needs ([a4869b6](https://github.com/pzyyll/langnext-app/commit/a4869b6b981dfc8d094199ec0f79953dd93a79ac))
* **macos:** inset app icon to 824px squircle per NSH and Apple guidelines ([070eb4e](https://github.com/pzyyll/langnext-app/commit/070eb4e1b7fce5e169fd7c9e6519e4c67411a0af))
* **macos:** let the alignment model download on Apple Silicon ([6d9c796](https://github.com/pzyyll/langnext-app/commit/6d9c796720b1f2fa00781d5492201c10d4a5015a))
* **macos:** let the selection surface take the pointer and fill its window ([efaa080](https://github.com/pzyyll/langnext-app/commit/efaa080deb6160ee6f859dace5f178de1904b58d))
* **macos:** mount the screen selection surface in the app ([39602e4](https://github.com/pzyyll/langnext-app/commit/39602e4698ac4fb5beae785c6abd7fd7739828ef))
* **macos:** read the selection the drag named, not the app's own focus ([84212c5](https://github.com/pzyyll/langnext-app/commit/84212c5122f20345f8431bb2dd11c08f9558776d))
* **macos:** run the event tap's loop so the double-copy arrives ([cdc6634](https://github.com/pzyyll/langnext-app/commit/cdc6634483bdf65823058a9360165d8c228a5ea8))
* **macos:** say which keys the app's own selection surface reads ([0043a7d](https://github.com/pzyyll/langnext-app/commit/0043a7de932251526d216019b340634153c84ce3))
* **macos:** take the release from the mouse while it drags ([963862d](https://github.com/pzyyll/langnext-app/commit/963862d2417852b82d53165eae338f505f115bad))
* **quick-translate:** name Input Monitoring when double copy cannot start on macOS ([f9aaf67](https://github.com/pzyyll/langnext-app/commit/f9aaf67a1c5e0eea4e30f757a0dcd79a22cfa751))
* **screen-capture:** align macOS overlay mask and dashed border with Windows ([8d07e43](https://github.com/pzyyll/langnext-app/commit/8d07e43ec78be39ed184cbdc6a374c65e35072bb))
* **settings:** use card foreground color on permissions card labels ([2a8b5b2](https://github.com/pzyyll/langnext-app/commit/2a8b5b29c58f70a2067c04545ecbfc18905b364a))
* **updater:** use compact themed update dialog ([51282b5](https://github.com/pzyyll/langnext-app/commit/51282b56575eac8cf09644bcf8fa9a0b3cf8717c))

## [0.1.1](https://github.com/pzyyll/langnext-app/compare/v0.1.0...v0.1.1) (2026-12-07)


### Bug Fixes

* **dictionary:** avoid reloading HTML entry when drawer notice state changes ([cee1347](https://github.com/pzyyll/langnext-app/commit/cee134799b20ed289bcfecc407894213a9e93309))
* **dictionary:** move drawer error notices below tabs as dismissible banners ([37db33e](https://github.com/pzyyll/langnext-app/commit/37db33e9cd1a9e8ad6407b3a2d60108c831941b7))
* **quick-translate:** unify output surface background and keep last card divider ([fceb019](https://github.com/pzyyll/langnext-app/commit/fceb019df0b77c23aa6b9cdcebbcde50caa2cfdd))
* **sentence-alignment:** save the semantic model under models ([638d0e4](https://github.com/pzyyll/langnext-app/commit/638d0e420f76e01340820ac1402024c13554a084))
