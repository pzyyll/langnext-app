# Changelog

## [0.3.0](https://github.com/pzyyll/langnext-app/compare/v0.2.1...v0.3.0) (2026-12-08)


### Features

* **macos:** ask for the screen and input grants in settings ([c16a263](https://github.com/pzyyll/langnext-app/commit/c16a263ad535597a78db539cd5ee9784215cd34d))
* **macos:** capture a screen rectangle as PNG ([46463e1](https://github.com/pzyyll/langnext-app/commit/46463e1758aa62e6894bf863420aa42a187f1674))
* **macos:** capture the screen through the app's selection surface ([ca04356](https://github.com/pzyyll/langnext-app/commit/ca04356df8698cdd1f6dd7a9cfdc5296c6da06ad))
* **macos:** convert a selection into the capture rectangle ([4415eee](https://github.com/pzyyll/langnext-app/commit/4415eeec7c8f005e6dd2235dcd1575f710585dd7))
* **macos:** draw the screen selection surface in the app ([e4d8469](https://github.com/pzyyll/langnext-app/commit/e4d8469f1c1812a4a2a20babf345b19e50a0897c))
* **macos:** expose a rectangle capture to the interface ([ee0ba5e](https://github.com/pzyyll/langnext-app/commit/ee0ba5ec8388341dd72c6127323db5cf2a058e4c))
* **macos:** hand the rectangle to the native capture ([9bf7a3a](https://github.com/pzyyll/langnext-app/commit/9bf7a3a04ac1a04a0178911536526ae3a56dea80))
* **macos:** list system fonts and open folders on macOS ([e5d01ab](https://github.com/pzyyll/langnext-app/commit/e5d01abb3d1c318e277480693a5dfd6ac92a5163))
* **macos:** listen for the double copy with an event tap ([891ae6a](https://github.com/pzyyll/langnext-app/commit/891ae6aece4fce40798a3b9a2898288aea57dda1))
* **macos:** name Apple Silicon in the local inference copy ([86c3bbf](https://github.com/pzyyll/langnext-app/commit/86c3bbf37567d4e843c7686dfe737dcdeaeb0654))
* **macos:** name the Command chord in the double-copy copy ([2a41495](https://github.com/pzyyll/langnext-app/commit/2a41495bb72240089c22b6aa1805da7652075c5b))
* **macos:** offer double-copy through the event tap ([f727260](https://github.com/pzyyll/langnext-app/commit/f727260af4e309c6bb6de79d8742473b6cceb307))
* **macos:** offer local OCR on Apple Silicon ([5fff22f](https://github.com/pzyyll/langnext-app/commit/5fff22f4feed5824a98f0e6ae9448660ffade36c))
* **macos:** offer sentence alignment on Apple Silicon ([d3a76b6](https://github.com/pzyyll/langnext-app/commit/d3a76b617d2a0a108e240ae3c5af04baf9f23e48))
* **macos:** pick dictionary files with the system panel ([62dc076](https://github.com/pzyyll/langnext-app/commit/62dc076e921f4f08b834cce6f20df78135681f95))
* **macos:** report pointer presses and drags through the event tap ([714a70d](https://github.com/pzyyll/langnext-app/commit/714a70db56f8ed5e9e52d0281e6e6a9d31605b9e))
* **macos:** report the screen and input grants ([694b0a1](https://github.com/pzyyll/langnext-app/commit/694b0a1e7b287a25513a3569a3728588a88b8703))
* **macos:** run local inference on Apple Silicon ([eb51854](https://github.com/pzyyll/langnext-app/commit/eb518545e63071a6c5249be1e99715606864608b))
* **macos:** run local OCR and sentence alignment on Intel Macs ([e09a646](https://github.com/pzyyll/langnext-app/commit/e09a6469a9b39a9b6052aca0d65cc8db3bf0194b))
* **macos:** show sentence alignment where the model runs ([5dfd22d](https://github.com/pzyyll/langnext-app/commit/5dfd22dc3dcb6048326f278cb195df2564f92290))
* **selection:** read the macOS selection with the Accessibility API ([af03445](https://github.com/pzyyll/langnext-app/commit/af03445e4ae535b0b75e72d510c4737924c26868))
* **settings:** show every macOS permission with its state ([ab3c8e7](https://github.com/pzyyll/langnext-app/commit/ab3c8e7e489bfccfda15a7b3f6aca56861b84703))
* **shortcuts:** log which chords the system takes ([fc5b34d](https://github.com/pzyyll/langnext-app/commit/fc5b34d374eac77f193e128e4c82f60962db413a))
* **shortcuts:** register each action only where the platform runs it ([832b3a0](https://github.com/pzyyll/langnext-app/commit/832b3a054222237303eff86520dea4ae2bdb778b))
* **shortcuts:** take Command chords on macOS ([11c000e](https://github.com/pzyyll/langnext-app/commit/11c000ea90ef98181935777cb8156a13ba10882b))
* **updater:** add Check for Updates menu entry ([e660d2f](https://github.com/pzyyll/langnext-app/commit/e660d2f4c66637676b4c13007c0e8568614a32d5))


### Bug Fixes

* **build:** link the Clang runtime for Apple Silicon ONNX Runtime ([87e1946](https://github.com/pzyyll/langnext-app/commit/87e19461bdb0357e1202a35a01b256f6b225115b))
* **dictionary:** avoid reloading HTML entry when drawer notice state changes ([cee1347](https://github.com/pzyyll/langnext-app/commit/cee134799b20ed289bcfecc407894213a9e93309))
* **dictionary:** embed the full entry in macOS's web view ([edc5320](https://github.com/pzyyll/langnext-app/commit/edc5320eaa7f3f2b798ad8d73427a8b152e75849))
* **dictionary:** move drawer error notices below tabs as dismissible banners ([37db33e](https://github.com/pzyyll/langnext-app/commit/37db33e9cd1a9e8ad6407b3a2d60108c831941b7))
* **macos:** capture the rectangle the window server reports ([e871968](https://github.com/pzyyll/langnext-app/commit/e8719686cbf5592fefb5a0bac46f05f278ca0248))
* **macos:** capture the screen after the selection surface closes ([bdf4941](https://github.com/pzyyll/langnext-app/commit/bdf494190d33668ffd3eae81b40c56d5ec809a73))
* **macos:** dim the selection surface with a valid color ([a36d027](https://github.com/pzyyll/langnext-app/commit/a36d02711ac4bf8e7c666c3f575bf8a1f3470881))
* **macos:** end the selection where the button is released ([9de9782](https://github.com/pzyyll/langnext-app/commit/9de9782ea4fcfe27c7cd7e25c42525e079421b0e))
* **macos:** gate PaddleOCR and alignment on the host architecture ([f94838f](https://github.com/pzyyll/langnext-app/commit/f94838f3a3efc63df2b368a7d9e86d9d7eb731e4))
* **macos:** give the capture port its logger ([ec6bf94](https://github.com/pzyyll/langnext-app/commit/ec6bf94f8d3766f848b5de78d123523d7501346d))
* **macos:** grant the overlay windows the selection surface needs ([a4869b6](https://github.com/pzyyll/langnext-app/commit/a4869b6b981dfc8d094199ec0f79953dd93a79ac))
* **macos:** inset app icon to 824px squircle per NSH and Apple guidelines ([070eb4e](https://github.com/pzyyll/langnext-app/commit/070eb4e1b7fce5e169fd7c9e6519e4c67411a0af))
* **macos:** keep the one-shot capture lint-clean ([b44ad6b](https://github.com/pzyyll/langnext-app/commit/b44ad6b85f9264480667349e27950573eb5e6ce0))
* **macos:** let the alignment model download on Apple Silicon ([6d9c796](https://github.com/pzyyll/langnext-app/commit/6d9c796720b1f2fa00781d5492201c10d4a5015a))
* **macos:** let the selection surface take the pointer and fill its window ([efaa080](https://github.com/pzyyll/langnext-app/commit/efaa080deb6160ee6f859dace5f178de1904b58d))
* **macos:** mount the screen selection surface in the app ([39602e4](https://github.com/pzyyll/langnext-app/commit/39602e4698ac4fb5beae785c6abd7fd7739828ef))
* **macos:** read Command from the event flags for double-copy ([484d35f](https://github.com/pzyyll/langnext-app/commit/484d35fdc960ecd08350144b82469c9cb3a35d3a))
* **macos:** read the selection the drag named, not the app's own focus ([84212c5](https://github.com/pzyyll/langnext-app/commit/84212c5122f20345f8431bb2dd11c08f9558776d))
* **macos:** refuse a capture without the screen grant ([64067d8](https://github.com/pzyyll/langnext-app/commit/64067d828010d75d885f56ae0c51aeffd4128c91))
* **macos:** run the event tap's loop so the double-copy arrives ([cdc6634](https://github.com/pzyyll/langnext-app/commit/cdc6634483bdf65823058a9360165d8c228a5ea8))
* **macos:** say which keys the app's own selection surface reads ([0043a7d](https://github.com/pzyyll/langnext-app/commit/0043a7de932251526d216019b340634153c84ce3))
* **macos:** take the release from the mouse while it drags ([963862d](https://github.com/pzyyll/langnext-app/commit/963862d2417852b82d53165eae338f505f115bad))
* **quick-translate:** name Input Monitoring when double copy cannot start on macOS ([f9aaf67](https://github.com/pzyyll/langnext-app/commit/f9aaf67a1c5e0eea4e30f757a0dcd79a22cfa751))
* **quick-translate:** take Command for the macOS lookup chord ([76b85b7](https://github.com/pzyyll/langnext-app/commit/76b85b70200be1ef1ea1f6380f7ee38caadbd4c7))
* **quick-translate:** take select-all in the editor's own chord syntax ([e7a44b9](https://github.com/pzyyll/langnext-app/commit/e7a44b9209ca054c5bab2e267ab9bdadeb13a9d1))
* **quick-translate:** unify output surface background and keep last card divider ([fceb019](https://github.com/pzyyll/langnext-app/commit/fceb019df0b77c23aa6b9cdcebbcde50caa2cfdd))
* **screen-capture:** align macOS overlay mask and dashed border with Windows ([8d07e43](https://github.com/pzyyll/langnext-app/commit/8d07e43ec78be39ed184cbdc6a374c65e35072bb))
* **sentence-alignment:** save the semantic model under models ([638d0e4](https://github.com/pzyyll/langnext-app/commit/638d0e420f76e01340820ac1402024c13554a084))
* **settings:** explain the capture limit only where it applies ([17d553a](https://github.com/pzyyll/langnext-app/commit/17d553ad26e4cbd0658d83674e7800ecfa053bf9))
* **settings:** use card foreground color on permissions card labels ([2a8b5b2](https://github.com/pzyyll/langnext-app/commit/2a8b5b29c58f70a2067c04545ecbfc18905b364a))
* **updater:** use compact themed update dialog ([51282b5](https://github.com/pzyyll/langnext-app/commit/51282b56575eac8cf09644bcf8fa9a0b3cf8717c))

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
