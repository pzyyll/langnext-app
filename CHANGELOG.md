# Changelog

## [0.3.1](https://github.com/pzyyll/langnext-app/compare/v0.3.0...v0.3.1) (2026-12-12)


### Bug Fixes

* **selection:** read focused windowless documents and allow copy fallback ([8119d83](https://github.com/pzyyll/langnext-app/commit/8119d83d965162bf92a96e2da9252e800117ee3e))

## [0.3.0](https://github.com/pzyyll/langnext-app/compare/v0.2.1...v0.3.0) (2026-12-10)


### Features

* **app:** assemble built-in feature modules at startup ([9927a2e](https://github.com/pzyyll/langnext-app/commit/9927a2eef7dc3a866fdfea28e13ce68466bef2a4))
* **deepl:** translate documents through the file protocol ([ce4c104](https://github.com/pzyyll/langnext-app/commit/ce4c10483b2d605b62df03ca792af5f749b3a549))
* **document-translation:** add local TXT, Markdown, and DOCX translation ([170f882](https://github.com/pzyyll/langnext-app/commit/170f882d1fc9e668246c6c1902d5bd1c24e66014))
* **document-translation:** add the document page to the main window ([fa5b33c](https://github.com/pzyyll/langnext-app/commit/fa5b33cd9895ea7231cabcca43a3390bd2ce922c))
* **document-translation:** redesign onboarding and workspace UI with quota and history ([d378de3](https://github.com/pzyyll/langnext-app/commit/d378de323d94c64b2d4b989afeea00483a091b33))
* **document-translation:** run one document job without resubmitting it ([30c0a83](https://github.com/pzyyll/langnext-app/commit/30c0a8310343181ab5d9807920139ec7fc0fc364))
* **document-translation:** store recent history in SQLite ([a240265](https://github.com/pzyyll/langnext-app/commit/a240265bccc6551d9173cc5b5a9e790d9dbddfb7))
* **document-translation:** streamline UI, support auto target, and unify page layout ([45b29b4](https://github.com/pzyyll/langnext-app/commit/45b29b449cb3b7652f89566ad7d325abfff64094))
* **http:** send document calls without logging their contents ([d9d80b7](https://github.com/pzyyll/langnext-app/commit/d9d80b769bdb888f2eec734f410f622f4b5f77f7))
* **image-translation:** add Images page with positioned OCR and composed results ([b3cdf9a](https://github.com/pzyyll/langnext-app/commit/b3cdf9a73350f4a0746aff8f49f05e25b5ad9d34))
* **image-translation:** add the Images page ([51b337e](https://github.com/pzyyll/langnext-app/commit/51b337e76cee98eb5862e54b0193154019b6c820))
* **image-translation:** align the empty Images dropzone with the prototype ([503f1a5](https://github.com/pzyyll/langnext-app/commit/503f1a57fe8e6323104d7b51003b08874b63038a))
* **image-translation:** align the Images page with the supplied prototype ([8026f8f](https://github.com/pzyyll/langnext-app/commit/8026f8ff2c9166dbb0e6297a7a4d6296c6c96cc6))
* **image-translation:** animate unified translation progress and preview stage ([f50bf94](https://github.com/pzyyll/langnext-app/commit/f50bf9491742256b33c8ae05fb87809e89936b7d))
* **image-translation:** keep the toolbar choices across launches ([0d24efb](https://github.com/pzyyll/langnext-app/commit/0d24efb41bb4f4d48605e4f791d20ce5b85f2848))
* **integrations:** hide the document receipt inside the job ([90b280d](https://github.com/pzyyll/langnext-app/commit/90b280dde07c77456ce3dfbb1ffb74a2231bb725))
* **integrations:** register Anki as a wordbook destination ([6610af3](https://github.com/pzyyll/langnext-app/commit/6610af3c1fd14340fddc5f939b7936d36f3d6321))
* **integrations:** register DeepL document translation ([32b930b](https://github.com/pzyyll/langnext-app/commit/32b930b8db27bd5f3ed51d833394bf0d4b22dcc7))
* **platform:** open and save document files locally ([65958b1](https://github.com/pzyyll/langnext-app/commit/65958b17d13d290539b6794b3ed0f1ff74ef522a))
* **presets:** opt DeepL presets into document translation ([98dff81](https://github.com/pzyyll/langnext-app/commit/98dff81b2b437d3c5491af5afbfbdb5488c10af3))
* **quick-translate:** blink a block cursor while a reply streams ([c360688](https://github.com/pzyyll/langnext-app/commit/c36068804730bc78ca19afe0214d7453eff2727f))
* **settings:** host Wordbook destinations from the integration registry ([dafd9d0](https://github.com/pzyyll/langnext-app/commit/dafd9d0f531216de8cb6ead887f8dcda8a11540a))
* **settings:** render sections from assembled feature modules ([425cc90](https://github.com/pzyyll/langnext-app/commit/425cc90976c8c54dbea9dc0f9224358ee4f230f1))
* **sidebar:** put documents and images above channels ([6e6eef6](https://github.com/pzyyll/langnext-app/commit/6e6eef6523235620720b5960ec2b42ce149e5ad5))
* **wordbook:** dispatch collection to one selected destination ([d7124ce](https://github.com/pzyyll/langnext-app/commit/d7124ce042280e483b3e77226c0a5169f0aebe9b))


### Bug Fixes

* **document-translation:** ask to turn on the switch when an account exists ([b7394c8](https://github.com/pzyyll/langnext-app/commit/b7394c85dc7f53248f0360e067a214b55845e95c))
* **document-translation:** fall back when the Markdown handler fails ([3741fee](https://github.com/pzyyll/langnext-app/commit/3741feef54c39a39d61a4886f6f7b0445ed1677d))
* **document-translation:** open Markdown results and remove duplicate hints ([ff36e52](https://github.com/pzyyll/langnext-app/commit/ff36e52a4035cea051928cecafe29008ae76fcf2))
* **document-translation:** open Markdown results in a text editor ([57d2a55](https://github.com/pzyyll/langnext-app/commit/57d2a55aac0a80da3e6585a0954d082355e9277a))
* **http:** keep text request records valid for multipart uploads ([b9a35a6](https://github.com/pzyyll/langnext-app/commit/b9a35a64d970c6315fcecef7a2dd24fbf626d88a))
* **image-translation:** save the translated copy with the image's own extension ([b85c6c6](https://github.com/pzyyll/langnext-app/commit/b85c6c6bffffa49f4204812f6aee088957bbca58))
* **image-translation:** trim the empty hint and keep the history row inside its card ([1e856cf](https://github.com/pzyyll/langnext-app/commit/1e856cf813adadd835b1994f23d59db29fda9e8f))
* **settings:** keep the TTS sample and Save on one row ([5cb6c87](https://github.com/pzyyll/langnext-app/commit/5cb6c872fc7d46295289bc78bc59845435313439))
* **shell:** open the first rail destination on startup ([34261bf](https://github.com/pzyyll/langnext-app/commit/34261bff9d015e0304eb3c1c5de6befc525e3b0b))
* **sidebar:** use solid icons for selected document and image ([5035e0f](https://github.com/pzyyll/langnext-app/commit/5035e0f8ba1bf36b74d6646d44d7499e7523b6a4))
* **sidebar:** use the lined document icon for documents ([f5c1e70](https://github.com/pzyyll/langnext-app/commit/f5c1e7068aa44323d4a79c0304b0d17c612865d0))
* **wordbook:** discard replies for a changed destination ([342580c](https://github.com/pzyyll/langnext-app/commit/342580c716d09b185d376293f3098c66b60dc191))
* **wordbook:** hide collection for unreadable credentials ([b476de0](https://github.com/pzyyll/langnext-app/commit/b476de002a80442cb2943a615bf21d17ab2f30e4))
* **wordbook:** propagate unexpected destination load failures ([f9a5033](https://github.com/pzyyll/langnext-app/commit/f9a5033bdc01ff210952ab9b49ec4c41845a4c01))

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
